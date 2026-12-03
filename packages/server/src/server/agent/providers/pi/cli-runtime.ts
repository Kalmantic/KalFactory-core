import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { Logger } from "pino";

import { execCommand } from "../../../../utils/spawn.js";
import type { ProviderRuntimeSettings } from "../../provider-launch-config.js";
import {
  JSONL_RPC_NO_TIMEOUT,
  JsonlRpcProcess,
  type JsonlRpcLaunch,
} from "../jsonl-rpc-process.js";
import {
  buildPiLaunch,
  type PiRuntime,
  type PiRuntimeLaunch,
  type PiRuntimeSession,
  type PiStartSessionInput,
} from "./runtime.js";
import type {
  PiAgentMessage,
  PiModel,
  PiPromptAck,
  PiRpcCommand,
  PiRpcSlashCommand,
  PiRuntimeEvent,
  PiSessionState,
  PiSessionStats,
} from "./rpc-types.js";

const DEFAULT_PI_COMMAND: [string, ...string[]] = [
  process.env.PI_COMMAND ?? process.env.PI_ACP_PI_COMMAND ?? "pi",
];
const DEFAULT_COMMANDS_RPC_NAME = "get_commands";

/**
 * Pi RPC timeout policy:
 * - Control-plane / accept-and-stream (`prompt`, `get_state`, `abort`, …): default 30s
 * - Long-running blocking LLM jobs (`compact`): no wall-clock timeout — complete on
 *   response, process death, or session close (`JsonlRpcProcess.failAll` / `close`).
 */
const PI_COMPACT_REQUEST_TIMEOUT_MS = JSONL_RPC_NO_TIMEOUT;
const FACTORY_GOAL_PROBE_TIMEOUT_MS = 2_000;
const TESTED_FACTORY_GOAL_PI_VERSIONS = new Set(["1.4.0", "1.5.2"]);

/** The Factory launch was rejected before any session process was spawned. */
export class PiFactoryGoalPreSpawnError extends Error {
  constructor(cause: unknown) {
    super(
      `Factory Pi goal could not start: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
    this.name = "PiFactoryGoalPreSpawnError";
  }
}

type Which = (command: string, options: { all: true }) => Promise<string[]>;
const which = createRequire(import.meta.url)("which") as Which;

interface VerifiedPiExecutable {
  path: string;
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
}

async function describeExecutable(path: string): Promise<VerifiedPiExecutable> {
  const details = await stat(path);
  return {
    path,
    dev: details.dev,
    ino: details.ino,
    size: details.size,
    mtimeMs: details.mtimeMs,
    ctimeMs: details.ctimeMs,
  };
}

function sameExecutable(a: VerifiedPiExecutable, b: VerifiedPiExecutable): boolean {
  return (
    a.path === b.path &&
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeMs === b.mtimeMs &&
    a.ctimeMs === b.ctimeMs
  );
}

async function resolveDefaultPi(): Promise<string | null> {
  try {
    const candidates = await which("pi", { all: true });
    const first = candidates[0];
    return first && isAbsolute(first) ? await realpath(first) : null;
  } catch {
    return null;
  }
}

async function probePiVersion(executable: string): Promise<string> {
  // Do not pass API keys, OAuth variables or NODE_OPTIONS to the probe. The
  // official Pi offline flag is best-effort, not an OS network sandbox.
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    "PATH",
    "HOME",
    "USERPROFILE",
    "SYSTEMROOT",
    "WINDIR",
    "TMPDIR",
    "TEMP",
    "TMP",
    "XDG_DATA_HOME",
  ]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  env.PI_OFFLINE = "1";
  env.PI_TELEMETRY = "0";
  // Keep Pi's config and any accidental session state outside the user's home.
  // On failure, retain this directory: a timed-out launcher may have descendants.
  const probeDir = await mkdtemp(join(tmpdir(), "openkals-pi-version-"));
  env.PI_CODING_AGENT_DIR = probeDir;
  env.PI_CODING_AGENT_SESSION_DIR = join(probeDir, "sessions");
  const { stdout } = await execCommand(executable, ["--version"], {
    env,
    timeout: FACTORY_GOAL_PROBE_TIMEOUT_MS,
    killSignal: "SIGKILL",
    maxBuffer: 4_096,
  });
  await rm(probeDir, { recursive: true, force: true });
  return stdout.trim();
}

export interface PiCliRuntimeOptions {
  logger: Logger;
  runtimeSettings?: ProviderRuntimeSettings;
  command?: [string, ...string[]];
  commandsRpcName?: string;
  spawnProcess?: (launch: PiRuntimeLaunch) => ChildProcessWithoutNullStreams;
  /** Internal test seams; production resolves and probes its own default Pi. */
  resolveFactoryPi?: () => Promise<string | null>;
  readFactoryPiVersion?: (executable: string) => Promise<string>;
}

export class PiCliRuntime implements PiRuntime {
  private readonly command: [string, ...string[]];
  private readonly commandsRpcName: string;
  private readonly spawnProcess?: (launch: PiRuntimeLaunch) => ChildProcessWithoutNullStreams;
  private verifiedFactoryPi: VerifiedPiExecutable | null = null;
  private factoryProbe: Promise<boolean> | null = null;

  constructor(private readonly options: PiCliRuntimeOptions) {
    const command = options.command ?? DEFAULT_PI_COMMAND;
    this.command = [command[0], ...command.slice(1)];
    this.commandsRpcName = options.commandsRpcName ?? DEFAULT_COMMANDS_RPC_NAME;
    this.spawnProcess = options.spawnProcess;
  }

  supportsFactoryGoalTaskMessages(): Promise<boolean> {
    if (this.factoryProbe) return this.factoryProbe;
    const probe = this.runFactoryProbe();
    this.factoryProbe = probe;
    void probe.finally(() => {
      if (this.factoryProbe === probe) this.factoryProbe = null;
    });
    return probe;
  }

  private async runFactoryProbe(): Promise<boolean> {
    if (!this.usesDefaultFactoryPi()) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const deadline = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), FACTORY_GOAL_PROBE_TIMEOUT_MS + 500);
      });
      const result = await Promise.race([this.probeFactoryPi(), deadline]);
      if (!result) {
        this.verifiedFactoryPi = null;
        return false;
      }
      this.verifiedFactoryPi = result;
      return true;
    } catch {
      this.verifiedFactoryPi = null;
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async probeFactoryPi(): Promise<VerifiedPiExecutable | null> {
    const path = await (this.options.resolveFactoryPi ?? resolveDefaultPi)();
    if (!path || !isAbsolute(path)) return null;
    const before = await describeExecutable(path);
    const version = await (this.options.readFactoryPiVersion ?? probePiVersion)(path);
    if (!TESTED_FACTORY_GOAL_PI_VERSIONS.has(version.trim())) return null;
    const after = await describeExecutable(path);
    return sameExecutable(before, after) ? after : null;
  }

  private usesDefaultFactoryPi(): boolean {
    return Boolean(
      this.command.length === 1 &&
      this.command[0] === "pi" &&
      !this.options.runtimeSettings?.command &&
      !hasPathOverride(this.options.runtimeSettings?.env) &&
      (!this.spawnProcess || (this.options.resolveFactoryPi && this.options.readFactoryPiVersion)),
    );
  }

  private async verifiedGoalCommand(input: PiStartSessionInput): Promise<string | undefined> {
    if (!input.requireFactoryGoalTaskMessages) return undefined;
    const verified = this.verifiedFactoryPi;
    if (!verified || !this.usesDefaultFactoryPi() || !isIsolatedGoalLaunch(input)) {
      throw new Error(
        "Factory Pi goals require a verified default Pi installation at a tested version, without a custom command or PATH override.",
      );
    }
    const current = await describeExecutable(verified.path).catch(() => null);
    if (!current || !sameExecutable(verified, current)) {
      this.verifiedFactoryPi = null;
      throw new Error("The verified Pi executable changed. Refresh Pi and try again.");
    }
    input.signal?.throwIfAborted();
    return verified.path;
  }

  async startSession(input: PiStartSessionInput): Promise<PiRuntimeSession> {
    let launch: PiRuntimeLaunch;
    try {
      input.signal?.throwIfAborted();
      const verifiedCommand = await this.verifiedGoalCommand(input);
      launch = buildPiLaunch({
        command: verifiedCommand ? [verifiedCommand] : this.command,
        runtimeSettings: this.options.runtimeSettings,
        session: input,
      });
      input.signal?.throwIfAborted();
      input.factoryCreationAdmission?.();
    } catch (error) {
      if (input.requireFactoryGoalTaskMessages) throw new PiFactoryGoalPreSpawnError(error);
      throw error;
    }
    const [command, ...args] = launch.argv;
    const processLaunch: JsonlRpcLaunch = {
      command,
      args,
      cwd: launch.cwd,
      env: launch.env,
    };
    const spawn = this.spawnProcess;
    const processOptions = {
      launch: processLaunch,
      logger: this.options.logger,
      diagnosticName: "Pi RPC",
      ...(spawn ? { spawn: () => spawn(launch) } : {}),
    };
    const process = new JsonlRpcProcess(processOptions);
    if (input.signal?.aborted) {
      if (input.requireFactoryGoalTaskMessages) {
        await process.closeWithVerification(input.signal.reason);
        throw new Error(
          "[PI_FACTORY_GOAL_CLEANUP_UNCONFIRMED] Pi goal setup was interrupted; process cleanup could not be confirmed.",
        );
      }
      await process.close(input.signal.reason);
      input.signal.throwIfAborted();
    }
    return new PiCliRuntimeSession(process, this.commandsRpcName);
  }
}

function hasPathOverride(env: Record<string, string | undefined> | undefined): boolean {
  return Object.keys(env ?? {}).some((key) => key.toUpperCase() === "PATH");
}

function isIsolatedGoalLaunch(input: PiStartSessionInput): boolean {
  return (
    !hasPathOverride(input.env) &&
    input.noExtensionDiscovery === true &&
    input.noMcp === true &&
    (input.extraArgs?.length ?? 0) === 0
  );
}

class PiCliRuntimeSession implements PiRuntimeSession {
  describeProcessTree() {
    return this.process.describeProcessTree();
  }

  onProcessTreeChanged(callback: () => void): () => void {
    return this.process.onProcessTreeChanged(callback);
  }
  private readonly subscribers = new Set<(event: PiRuntimeEvent) => void>();

  constructor(
    private readonly process: JsonlRpcProcess,
    private readonly commandsRpcName: string,
  ) {
    process.onMessage((message) => {
      this.emit(message as PiRuntimeEvent);
    });
    process.onExit(({ error }) => {
      this.emit({ type: "process_exit", error: error.message });
    });
  }

  onEvent(callback: (event: PiRuntimeEvent) => void): () => void {
    this.subscribers.add(callback);
    return () => {
      this.subscribers.delete(callback);
    };
  }

  async prompt(
    message: string,
    images?: Array<{ type: "image"; data: string; mimeType: string }>,
  ): Promise<PiPromptAck> {
    const { id: requestId, promise } = this.process.startRequest({
      type: "prompt",
      message,
      ...(images?.length ? { images } : {}),
    });
    const data = await promise;
    if (typeof data === "object" && data !== null && !Array.isArray(data)) {
      const { agentInvoked } = data as Record<string, unknown>;
      if (typeof agentInvoked === "boolean") {
        return { requestId, agentInvoked };
      }
    }
    return { requestId };
  }

  async compact(customInstructions?: string): Promise<void> {
    // Compact is a blocking LLM summarization job; Pi only returns the RPC
    // response after the summary is written. A control-plane 30s timeout falsely
    // fails long sessions while the real compact continues (issue #1946).
    await this.request(
      {
        type: "compact",
        ...(customInstructions ? { customInstructions } : {}),
      },
      PI_COMPACT_REQUEST_TIMEOUT_MS,
    );
  }

  async setAutoCompaction(enabled: boolean): Promise<void> {
    await this.request({ type: "set_auto_compaction", enabled });
  }

  async abort(): Promise<void> {
    await this.request({ type: "abort" });
  }

  async getState(): Promise<PiSessionState> {
    return (await this.request({ type: "get_state" })) as PiSessionState;
  }

  async getMessages(): Promise<PiAgentMessage[]> {
    const data = (await this.request({ type: "get_messages" })) as { messages?: PiAgentMessage[] };
    return data.messages ?? [];
  }

  async getAvailableModels(timeoutMs?: number | null): Promise<PiModel[]> {
    const data = (await this.request({ type: "get_available_models" }, timeoutMs)) as {
      models?: PiModel[];
    };
    return data.models ?? [];
  }

  async setModel(provider: string, modelId: string): Promise<PiModel> {
    return (await this.request({ type: "set_model", provider, modelId })) as PiModel;
  }

  async setThinkingLevel(level: string): Promise<void> {
    await this.request({ type: "set_thinking_level", level: level as never });
  }

  async getSessionStats(): Promise<PiSessionStats> {
    // COMPAT(piGetStateFallback): added in v0.1.105 — older Oh My Pi binaries
    // lack the `get_session_stats` RPC command; fall back to extracting
    // context window usage from `get_state`. Remove after 2027-01-10 once the
    // supported Oh My Pi floor includes `get_session_stats`.
    let stats: PiSessionStats | undefined;
    try {
      stats = (await this.request({ type: "get_session_stats" })) as PiSessionStats;
    } catch {
      // get_session_stats not supported by this binary — will try get_state below
    }
    if (stats?.tokens == null && stats?.cost == null && stats?.contextUsage == null) {
      try {
        const state = (await this.request({ type: "get_state" })) as Record<string, unknown>;
        const ctx = state.contextUsage as
          | { tokens?: number | null; contextWindow?: number | null }
          | undefined;
        if (ctx) {
          return {
            contextUsage: {
              tokens: typeof ctx.tokens === "number" ? ctx.tokens : undefined,
              contextWindow: typeof ctx.contextWindow === "number" ? ctx.contextWindow : undefined,
            },
          };
        }
      } catch {
        // get_state also failed — nothing we can do
      }
    }
    return stats ?? {};
  }

  async getCommands(): Promise<PiRpcSlashCommand[]> {
    const data = (await this.request({ type: this.commandsRpcName })) as {
      commands?: PiRpcSlashCommand[];
    };
    return data.commands ?? [];
  }

  sendRawFrame(frame: object & { type: string }): void {
    this.process.send(frame);
  }

  respondToExtensionUiRequest(
    id: string,
    response: { value?: string; confirmed?: boolean; cancelled?: boolean },
  ): void {
    this.process.send({ type: "extension_ui_response", id, ...response });
  }

  cancelExtensionUiRequest(id: string): void {
    this.respondToExtensionUiRequest(id, { cancelled: true });
  }

  async close(): Promise<void> {
    await this.process.close(new Error("Pi RPC session is closed"));
  }

  closeWithVerification(): Promise<"exited" | "uncertain"> {
    return this.process.closeWithVerification(new Error("Pi goal bootstrap was abandoned"));
  }

  request(command: PiRpcCommand, timeoutMs?: number | null): Promise<unknown> {
    return this.process.request(command, timeoutMs);
  }

  private emit(event: PiRuntimeEvent): void {
    for (const subscriber of this.subscribers) {
      subscriber(event);
    }
  }
}
