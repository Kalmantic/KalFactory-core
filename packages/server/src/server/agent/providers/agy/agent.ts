import { randomUUID } from "node:crypto";
import type { ChildProcess } from "node:child_process";
import readline from "node:readline";
import type { Logger } from "pino";

import type {
  AgentCapabilityFlags,
  AgentClient,
  AgentLaunchContext,
  AgentMode,
  AgentPersistenceHandle,
  AgentPermissionRequest,
  AgentPermissionResponse,
  AgentPromptInput,
  AgentProvider,
  AgentRunOptions,
  AgentRunResult,
  AgentRuntimeInfo,
  AgentSession,
  AgentSessionConfig,
  AgentStreamEvent,
  AgentUsage,
  FetchCatalogOptions,
  ProviderCatalog,
  ProviderRefreshContext,
  SteerActiveTurnOptions,
  SteerResult,
} from "../../agent-sdk-types.js";
import { runProviderTurn } from "../provider-runner.js";
import { runProviderRefreshActivity } from "../../provider-refresh-deadline.js";
import {
  checkProviderLaunchAvailable,
  resolveProviderLaunch,
  type ProviderRuntimeSettings,
  type ResolvedProviderLaunch,
} from "../../provider-launch-config.js";
import { composeSystemPromptParts } from "../../system-prompt.js";
import {
  buildBinaryDiagnosticRows,
  buildCommandResolutionDiagnosticRows,
  formatProviderDiagnostic,
  formatProviderDiagnosticError,
} from "../diagnostic-utils.js";
import { execCommand, spawnProcess, type SpawnProcessOptions } from "../../../../utils/spawn.js";
import { terminateWithTreeKill, type ProcessTerminator } from "../../../../utils/tree-kill.js";
import {
  AGY_DEFAULT_MODE_ID,
  AGY_DEFAULT_THINKING_OPTION_ID,
  AGY_MODES,
  AGY_PROVIDER,
  parseAgyModelsOutput,
} from "./catalog.js";
import { buildAgyPrintArgs, resolveAgyModeId } from "./launch.js";
import { parseAgyStreamLine } from "./stream.js";

const AGY_BINARY = "agy";

const AGY_CAPABILITIES: AgentCapabilityFlags = {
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

export type AgyExec = (
  command: string,
  args: string[],
  options?: { cwd?: string; signal?: AbortSignal; envOverlay?: Record<string, string> },
) => Promise<{ stdout: string; stderr: string }>;

export type AgySpawn = (
  command: string,
  args: string[],
  options?: SpawnProcessOptions,
) => ChildProcess;

export interface AgyAgentClientOptions {
  logger: Logger;
  runtimeSettings?: ProviderRuntimeSettings;
  exec?: AgyExec;
  spawn?: AgySpawn;
  terminator?: ProcessTerminator;
}

function promptToText(prompt: AgentPromptInput): string {
  if (typeof prompt === "string") {
    return prompt;
  }
  return prompt
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n")
    .trim();
}

export class AgyAgentClient implements AgentClient {
  readonly provider: AgentProvider = AGY_PROVIDER;
  readonly capabilities = AGY_CAPABILITIES;
  private readonly logger: Logger;
  private readonly runtimeSettings?: ProviderRuntimeSettings;
  private readonly exec: AgyExec;
  private readonly spawn: AgySpawn;
  private readonly terminator: ProcessTerminator;

  constructor(options: AgyAgentClientOptions) {
    this.logger = options.logger;
    this.runtimeSettings = options.runtimeSettings;
    this.exec = options.exec ?? defaultExec;
    this.spawn = options.spawn ?? spawnProcess;
    this.terminator = options.terminator ?? terminateWithTreeKill;
  }

  async createSession(
    config: AgentSessionConfig,
    launchContext?: AgentLaunchContext,
  ): Promise<AgentSession> {
    return new AgyAgentSession({
      config,
      launchContext,
      logger: this.logger,
      runtimeSettings: this.runtimeSettings,
      spawn: this.spawn,
      terminator: this.terminator,
    });
  }

  async resumeSession(
    handle: AgentPersistenceHandle,
    overrides?: Partial<AgentSessionConfig>,
    launchContext?: AgentLaunchContext,
  ): Promise<AgentSession> {
    const cwd =
      typeof handle.metadata?.cwd === "string" ? handle.metadata.cwd : (overrides?.cwd ?? "");
    return new AgyAgentSession({
      config: {
        provider: AGY_PROVIDER,
        cwd,
        ...overrides,
      },
      launchContext,
      logger: this.logger,
      runtimeSettings: this.runtimeSettings,
      spawn: this.spawn,
      terminator: this.terminator,
      conversationId: handle.nativeHandle ?? handle.sessionId,
      sessionId: handle.sessionId,
    });
  }

  async fetchCatalog(
    options: FetchCatalogOptions,
    context?: ProviderRefreshContext,
  ): Promise<ProviderCatalog> {
    const launch = await this.resolveLaunch();
    const cwd = options.scope === "workspace" ? options.cwd : undefined;
    const stdout = await runProviderRefreshActivity(context, "agy models", async () => {
      const result = await this.exec(launch.command, [...launch.args, "models"], {
        cwd,
        signal: context?.signal,
        envOverlay: this.runtimeSettings?.env,
      });
      return result.stdout;
    });
    return {
      models: parseAgyModelsOutput(stdout),
      modes: AGY_MODES,
      defaultModeId: AGY_DEFAULT_MODE_ID,
    };
  }

  async isAvailable(): Promise<boolean> {
    try {
      const launch = await this.resolveLaunch();
      const availability = await checkProviderLaunchAvailable(launch);
      return availability.available;
    } catch {
      return false;
    }
  }

  async getDiagnostic(): Promise<{ diagnostic: string }> {
    try {
      const launch = await this.resolveLaunch();
      const availability = await checkProviderLaunchAvailable(launch);
      return {
        diagnostic: formatProviderDiagnostic("Antigravity", [
          ...(await buildCommandResolutionDiagnosticRows(launch, {
            knownBinaryNames: [AGY_BINARY],
          })),
          ...(await buildBinaryDiagnosticRows(launch, availability)),
        ]),
      };
    } catch (error) {
      return {
        diagnostic: formatProviderDiagnosticError("Antigravity", error),
      };
    }
  }

  private async resolveLaunch(): Promise<ResolvedProviderLaunch> {
    return await resolveProviderLaunch({
      commandConfig: this.runtimeSettings?.command,
      defaultBinary: AGY_BINARY,
    });
  }
}

function defaultExec(
  command: string,
  args: string[],
  options?: { cwd?: string; signal?: AbortSignal; envOverlay?: Record<string, string> },
) {
  return execCommand(command, args, {
    cwd: options?.cwd,
    signal: options?.signal,
    envOverlay: options?.envOverlay,
  });
}

interface AgyAgentSessionOptions {
  config: AgentSessionConfig;
  launchContext?: AgentLaunchContext;
  logger: Logger;
  runtimeSettings?: ProviderRuntimeSettings;
  spawn: AgySpawn;
  terminator: ProcessTerminator;
  conversationId?: string;
  sessionId?: string;
}

class AgyAgentSession implements AgentSession {
  readonly provider: AgentProvider = AGY_PROVIDER;
  readonly capabilities = AGY_CAPABILITIES;
  private readonly logger: Logger;
  private readonly runtimeSettings?: ProviderRuntimeSettings;
  private readonly spawn: AgySpawn;
  private readonly terminator: ProcessTerminator;
  private readonly launchContext?: AgentLaunchContext;
  private config: AgentSessionConfig;
  private sessionId: string;
  private conversationId: string | null;
  private modeId: string;
  private readonly listeners = new Set<(event: AgentStreamEvent) => void>();
  private child: ChildProcess | null = null;
  private currentTurnId: string | null = null;
  private threadStarted = false;
  private interrupting = false;

  constructor(options: AgyAgentSessionOptions) {
    this.logger = options.logger;
    this.runtimeSettings = options.runtimeSettings;
    this.spawn = options.spawn;
    this.terminator = options.terminator;
    this.launchContext = options.launchContext;
    this.config = options.config;
    this.sessionId = options.sessionId ?? randomUUID();
    this.conversationId = options.conversationId ?? null;
    this.modeId = resolveAgyModeId(options.config.modeId);
  }

  get id(): string | null {
    return this.conversationId ?? this.sessionId;
  }

  async run(prompt: AgentPromptInput, options?: AgentRunOptions): Promise<AgentRunResult> {
    return await runProviderTurn({
      prompt,
      runOptions: options,
      startTurn: (nextPrompt, runOptions) => this.startTurn(nextPrompt, runOptions),
      subscribe: (callback) => this.subscribe(callback),
      getSessionId: () => this.sessionId,
    });
  }

  async startTurn(
    prompt: AgentPromptInput,
    options?: AgentRunOptions,
  ): Promise<{ turnId: string }> {
    if (this.child) {
      throw new Error("Antigravity already has a turn in progress");
    }
    const turnId = randomUUID();
    this.currentTurnId = turnId;
    this.interrupting = false;
    this.emitThreadStarted();
    const userText = this.composePrompt(prompt);
    this.emit({
      type: "timeline",
      provider: this.provider,
      turnId,
      item: {
        type: "user_message",
        text: promptToText(prompt),
        ...(options?.clientMessageId ? { clientMessageId: options.clientMessageId } : {}),
      },
    });
    this.emit({ type: "turn_started", provider: this.provider, turnId });

    const launch = await resolveProviderLaunch({
      commandConfig: this.runtimeSettings?.command,
      defaultBinary: AGY_BINARY,
    });
    const args = buildAgyPrintArgs({
      launchArgs: launch.args,
      prompt: userText,
      modeId: this.modeId,
      model: this.config.model,
      thinkingOptionId: this.config.thinkingOptionId,
      conversationId: this.conversationId,
    });
    const child = this.spawn(launch.command, args, {
      cwd: this.config.cwd,
      envOverlay: {
        ...this.runtimeSettings?.env,
        ...this.launchContext?.env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.child = child;
    this.attachChild(child, turnId);
    return { turnId };
  }

  async steerActiveTurn(
    _prompt: AgentPromptInput,
    _options: SteerActiveTurnOptions,
  ): Promise<SteerResult> {
    return { status: "unavailable" };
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
      model: this.config.model ?? null,
      thinkingOptionId: this.config.thinkingOptionId ?? AGY_DEFAULT_THINKING_OPTION_ID,
      modeId: this.modeId,
    };
  }

  async getAvailableModes(): Promise<AgentMode[]> {
    return AGY_MODES;
  }

  async getCurrentMode(): Promise<string | null> {
    return this.modeId;
  }

  async setMode(modeId: string): Promise<void> {
    this.modeId = resolveAgyModeId(modeId);
    this.config = { ...this.config, modeId: this.modeId };
    this.emit({
      type: "mode_changed",
      provider: this.provider,
      currentModeId: this.modeId,
      availableModes: AGY_MODES,
    });
  }

  async setModel(modelId: string | null): Promise<void> {
    this.config = { ...this.config, model: modelId ?? undefined };
    this.emit({
      type: "model_changed",
      provider: this.provider,
      runtimeInfo: await this.getRuntimeInfo(),
    });
  }

  async setThinkingOption(thinkingOptionId: string | null): Promise<void> {
    this.config = { ...this.config, thinkingOptionId: thinkingOptionId ?? undefined };
    this.emit({
      type: "thinking_option_changed",
      provider: this.provider,
      thinkingOptionId: thinkingOptionId,
    });
  }

  getPendingPermissions(): AgentPermissionRequest[] {
    return [];
  }

  async respondToPermission(requestId: string, _response: AgentPermissionResponse): Promise<void> {
    throw new Error(`No pending permission request with id '${requestId}'`);
  }

  describePersistence(): AgentPersistenceHandle | null {
    return {
      provider: this.provider,
      sessionId: this.sessionId,
      nativeHandle: this.conversationId ?? undefined,
      metadata: {
        cwd: this.config.cwd,
        ...(this.config.model ? { model: this.config.model } : {}),
        ...(this.config.thinkingOptionId ? { thinkingOptionId: this.config.thinkingOptionId } : {}),
        modeId: this.modeId,
      },
    };
  }

  async interrupt(): Promise<void> {
    const child = this.child;
    if (!child) {
      return;
    }
    this.interrupting = true;
    await this.terminator(child, {
      gracefulTimeoutMs: 2_000,
      forceTimeoutMs: 1_000,
    });
  }

  async close(): Promise<void> {
    await this.interrupt();
    this.listeners.clear();
  }

  private composePrompt(prompt: AgentPromptInput): string {
    const userText = promptToText(prompt);
    const instructions = composeSystemPromptParts(
      this.config.systemPrompt,
      this.config.daemonAppendSystemPrompt,
    );
    if (!instructions) {
      return userText;
    }
    return `${instructions}\n\n${userText}`;
  }

  private attachChild(child: ChildProcess, turnId: string): void {
    const stdout = child.stdout;
    if (!stdout) {
      this.finishTurn(turnId, { type: "failed", error: "Antigravity produced no stdout" });
      return;
    }
    const rl = readline.createInterface({ input: stdout });
    let sawResult = false;
    let emittedAssistant = false;

    rl.on("line", (line) => {
      const event = parseAgyStreamLine(line);
      if (!event) {
        return;
      }
      if (event.type === "init") {
        this.conversationId = event.conversationId;
        return;
      }
      if (event.type === "text") {
        emittedAssistant = true;
        this.emit({
          type: "timeline",
          provider: this.provider,
          turnId,
          item: { type: "assistant_message", text: event.text },
        });
        return;
      }
      if (event.type === "tool_start") {
        this.emit({
          type: "timeline",
          provider: this.provider,
          turnId,
          item: {
            type: "tool_call",
            callId: event.callId,
            name: event.name,
            detail: event.detail,
            status: "running",
            error: null,
          },
        });
        return;
      }
      if (event.type === "tool_end") {
        this.emit({
          type: "timeline",
          provider: this.provider,
          turnId,
          item: {
            type: "tool_call",
            callId: event.callId,
            name: event.name,
            detail: event.detail,
            status: "completed",
            error: null,
          },
        });
        return;
      }
      if (event.type === "result") {
        sawResult = true;
        if (event.conversationId) {
          this.conversationId = event.conversationId;
        }
        if (!emittedAssistant && event.response.length > 0) {
          this.emit({
            type: "timeline",
            provider: this.provider,
            turnId,
            item: { type: "assistant_message", text: event.response },
          });
        }
        if (event.status === "SUCCESS") {
          this.finishTurn(turnId, { type: "completed", usage: event.usage });
          return;
        }
        this.finishTurn(turnId, {
          type: "failed",
          error: event.response.length > 0 ? event.response : `Antigravity status ${event.status}`,
        });
      }
    });

    child.stderr?.on("data", (chunk: Buffer | string) => {
      const text = chunk.toString();
      if (text.trim().length > 0) {
        this.logger.debug({ provider: AGY_PROVIDER, text }, "agy stderr");
      }
    });

    child.once("error", (error) => {
      this.finishTurn(turnId, { type: "failed", error: error.message });
    });
    child.once("exit", (code, signal) => {
      rl.close();
      if (this.currentTurnId !== turnId) {
        return;
      }
      if (this.interrupting) {
        this.finishTurn(turnId, { type: "canceled", reason: "interrupted" });
        return;
      }
      if (sawResult) {
        return;
      }
      const reason =
        signal != null
          ? `Antigravity exited from signal ${signal}`
          : `Antigravity exited with code ${code ?? "unknown"}`;
      this.finishTurn(turnId, { type: "failed", error: reason });
    });
  }

  private finishTurn(
    turnId: string,
    outcome:
      | { type: "completed"; usage?: AgentUsage }
      | { type: "failed"; error: string }
      | { type: "canceled"; reason: string },
  ): void {
    if (this.currentTurnId !== turnId) {
      return;
    }
    this.currentTurnId = null;
    this.child = null;
    if (outcome.type === "completed") {
      this.emit({
        type: "turn_completed",
        provider: this.provider,
        turnId,
        usage: outcome.usage,
      });
      return;
    }
    if (outcome.type === "canceled") {
      this.emit({
        type: "turn_canceled",
        provider: this.provider,
        turnId,
        reason: outcome.reason,
      });
      return;
    }
    this.emit({
      type: "turn_failed",
      provider: this.provider,
      turnId,
      error: outcome.error,
    });
  }

  private emitThreadStarted(): void {
    if (this.threadStarted) {
      return;
    }
    this.threadStarted = true;
    this.emit({
      type: "thread_started",
      provider: this.provider,
      sessionId: this.sessionId,
    });
  }

  private emit(event: AgentStreamEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }
}
