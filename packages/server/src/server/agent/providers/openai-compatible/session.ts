import { randomUUID } from "node:crypto";

import { proposeTerminalCommand, spokenConfirmation } from "@openkals/protocol/terminal-intent";
import type {
  AgentCapabilityFlags,
  AgentMode,
  AgentPermissionRequest,
  AgentPermissionResponse,
  AgentPersistenceHandle,
  AgentPromptInput,
  AgentProvider,
  AgentRunOptions,
  AgentRunResult,
  AgentRuntimeInfo,
  AgentSession,
  AgentStreamEvent,
} from "../../agent-sdk-types.js";
import { runProviderTurn } from "../provider-runner.js";
import { readChatCompletionText, type OpenModelsConfig } from "./config.js";
import { runShellCommand, type ShellRunInput } from "./shell.js";

export const OPEN_MODELS_PROVIDER = "open-models";

export const OPEN_MODELS_MODES: AgentMode[] = [
  {
    id: "ask",
    label: "Ask first",
    description: "Preview terminal commands before they run",
  },
  {
    id: "auto",
    label: "Run safe commands",
    description: "Run commands that do not look destructive, and ask before the rest",
  },
];

const CAPABILITIES: AgentCapabilityFlags = {
  supportsStreaming: true,
  supportsSessionPersistence: true,
  supportsSessionListing: false,
  supportsDynamicModes: false,
  supportsMcpServers: false,
  supportsReasoningStream: false,
  supportsToolInvocations: true,
  supportsRewindConversation: false,
  supportsRewindFiles: false,
  supportsRewindBoth: false,
};

export type OpenModelsFetch = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

export interface OpenModelsSessionOptions {
  config: OpenModelsConfig;
  cwd: string;
  modeId?: string | null;
  sessionId?: string;
  fetch?: OpenModelsFetch;
  runCommand?: (input: ShellRunInput) => Promise<number>;
}

function promptToText(prompt: AgentPromptInput): string {
  if (typeof prompt === "string") return prompt;
  return prompt
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n")
    .trim();
}

export class OpenModelsSession implements AgentSession {
  readonly provider: AgentProvider = OPEN_MODELS_PROVIDER;
  readonly capabilities = CAPABILITIES;
  readonly id: string;
  private readonly config: OpenModelsConfig;
  private readonly cwd: string;
  private modeId: string;
  private readonly fetchImpl: OpenModelsFetch;
  private readonly runCommand: (input: ShellRunInput) => Promise<number>;
  private readonly listeners = new Set<(event: AgentStreamEvent) => void>();
  private readonly pending = new Map<string, (response: AgentPermissionResponse) => void>();
  private readonly messages: { role: "user" | "assistant"; content: string }[] = [];
  private abort: AbortController | null = null;
  private turnId: string | null = null;

  constructor(options: OpenModelsSessionOptions) {
    this.config = options.config;
    this.cwd = options.cwd;
    this.modeId = options.modeId === "auto" ? "auto" : "ask";
    this.id = options.sessionId ?? randomUUID();
    this.fetchImpl = options.fetch ?? ((url, init) => fetch(url, init));
    this.runCommand = options.runCommand ?? runShellCommand;
  }

  async run(prompt: AgentPromptInput, options?: AgentRunOptions): Promise<AgentRunResult> {
    return await runProviderTurn({
      prompt,
      runOptions: options,
      startTurn: (nextPrompt, runOptions) => this.startTurn(nextPrompt, runOptions),
      subscribe: (callback) => this.subscribe(callback),
      getSessionId: () => this.id,
    });
  }

  async startTurn(
    prompt: AgentPromptInput,
    _options?: AgentRunOptions,
  ): Promise<{ turnId: string }> {
    if (this.turnId) throw new Error("Open models already has a turn in progress");
    const turnId = randomUUID();
    this.turnId = turnId;
    this.abort = new AbortController();
    void this.executeTurn(turnId, promptToText(prompt));
    return { turnId };
  }

  subscribe(callback: (event: AgentStreamEvent) => void): () => void {
    this.listeners.add(callback);
    return () => {
      this.listeners.delete(callback);
    };
  }

  async *streamHistory(): AsyncGenerator<AgentStreamEvent> {}

  async getRuntimeInfo(): Promise<AgentRuntimeInfo> {
    return {
      provider: this.provider,
      sessionId: this.id,
      model: this.config.model,
      modeId: this.modeId,
    };
  }

  async getAvailableModes(): Promise<AgentMode[]> {
    return OPEN_MODELS_MODES;
  }

  async getCurrentMode(): Promise<string | null> {
    return this.modeId;
  }

  async setMode(modeId: string): Promise<void> {
    if (modeId === "ask" || modeId === "auto") this.modeId = modeId;
  }

  getPendingPermissions(): AgentPermissionRequest[] {
    return [];
  }

  async respondToPermission(requestId: string, response: AgentPermissionResponse): Promise<void> {
    const resolve = this.pending.get(requestId);
    if (!resolve) return;
    this.pending.delete(requestId);
    this.emit({
      type: "permission_resolved",
      provider: this.provider,
      requestId,
      resolution: response,
      turnId: this.turnId ?? undefined,
    });
    resolve(response);
  }

  describePersistence(): AgentPersistenceHandle {
    return {
      provider: this.provider,
      sessionId: this.id,
      nativeHandle: this.id,
      metadata: { cwd: this.cwd },
    };
  }

  async interrupt(): Promise<void> {
    this.abort?.abort();
    for (const [requestId, resolve] of this.pending) {
      resolve({ behavior: "deny", message: "Interrupted" });
      this.pending.delete(requestId);
    }
    if (this.turnId) {
      this.emit({
        type: "turn_canceled",
        provider: this.provider,
        reason: "interrupted",
        turnId: this.turnId,
      });
      this.turnId = null;
    }
  }

  async close(): Promise<void> {
    await this.interrupt();
  }

  private async executeTurn(turnId: string, text: string): Promise<void> {
    this.emit({ type: "turn_started", provider: this.provider, turnId });
    try {
      const proposal = proposeTerminalCommand(text.replace(/^\/go\s+/, ""));
      if (proposal.command && (text.startsWith("/go ") || proposal.confident)) {
        await this.runTerminalTask(turnId, proposal.command, proposal.risky);
      } else {
        const answer = await this.completeChat(text);
        this.say(turnId, answer);
      }
      if (this.abort?.signal.aborted) return;
      this.emit({ type: "turn_completed", provider: this.provider, turnId });
    } catch (error) {
      if (this.abort?.signal.aborted) return;
      const message = error instanceof Error ? error.message : String(error);
      this.emit({ type: "turn_failed", provider: this.provider, error: message, turnId });
    } finally {
      if (this.turnId === turnId) this.turnId = null;
    }
  }

  private async runTerminalTask(turnId: string, command: string, risky: boolean): Promise<void> {
    const ask = this.modeId !== "auto" || risky;
    if (ask) {
      const allowed = await this.askToRun(turnId, command, risky);
      if (this.abort?.signal.aborted) return;
      if (!allowed) {
        this.say(turnId, "Not run.");
        return;
      }
    }
    const lines: string[] = [];
    const code = await this.runCommand({
      command,
      cwd: this.cwd,
      signal: this.abort?.signal ?? new AbortController().signal,
      onLine: (line) => {
        lines.push(line);
        this.say(turnId, line);
      },
    });
    this.say(turnId, lines.length === 0 ? `Exit ${code}` : `Exit ${code}`);
  }

  private async askToRun(turnId: string, command: string, risky: boolean): Promise<boolean> {
    const requestId = randomUUID();
    const request: AgentPermissionRequest = {
      id: requestId,
      provider: this.provider,
      name: "terminal",
      kind: "tool",
      title: spokenConfirmation(command, risky),
      description: command,
      actions: [
        { id: "reject", label: "Don't run", behavior: "deny", variant: "danger" },
        { id: "accept", label: "Run", behavior: "allow", variant: "primary" },
      ],
    };
    this.emit({ type: "permission_requested", provider: this.provider, request, turnId });
    const response = await new Promise<AgentPermissionResponse>((resolve) => {
      this.pending.set(requestId, resolve);
    });
    return response.behavior === "allow";
  }

  private async completeChat(text: string): Promise<string> {
    this.messages.push({ role: "user", content: text });
    const response = await this.fetchImpl(`${this.config.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.config.apiKey}`,
      },
      body: JSON.stringify({
        model: this.config.model,
        stream: true,
        messages: [
          {
            role: "system",
            content:
              "You are a coding agent in KalFactory. Prefer a short answer and one next command when the user is stuck.",
          },
          ...this.messages,
        ],
      }),
      signal: this.abort?.signal,
    });
    const body = await response.text();
    if (!response.ok) {
      throw new Error(`Open models request failed (${response.status}): ${body.slice(0, 300)}`);
    }
    const answer = readChatCompletionText(body);
    this.messages.push({ role: "assistant", content: answer });
    return answer;
  }

  private say(turnId: string, text: string): void {
    this.emit({
      type: "timeline",
      provider: this.provider,
      turnId,
      item: { type: "assistant_message", text },
    });
  }

  private emit(event: AgentStreamEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}
