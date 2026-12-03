import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve as resolvePath } from "node:path";
import type { Logger } from "pino";
import stripAnsi from "strip-ansi";
import { z } from "zod";

import {
  type AgentCapabilityFlags,
  type AgentClient,
  type AgentFeature,
  type AgentLaunchContext,
  type AgentMetadata,
  type AgentMode,
  type AgentModelDefinition,
  type McpServerConfig,
  type AgentPermissionRequest,
  type AgentPermissionResponse,
  type AgentProviderNotice,
  type AgentPersistenceHandle,
  type AgentPromptInput,
  type AgentProvider,
  type AgentRunOptions,
  type AgentRunResult,
  type AgentRecoveryGoalObservation,
  type FactoryRecoveryStopInput,
  type AgentRuntimeInfo,
  type AgentSession,
  type AgentSessionConfig,
  type AgentSlashCommand,
  type AgentSlashCommandKind,
  type AgentStreamEvent,
  type FetchCatalogOptions,
  type FactorySessionGoalState,
  type FactorySessionGoalTransition,
  type ImportableProviderSession,
  type ImportProviderSessionContext,
  type ImportProviderSessionInput,
  type ListImportableSessionsOptions,
  type ProviderCatalog,
  type ProviderRefreshContext,
  type ToolCallDetail,
} from "../../agent-sdk-types.js";
import { importSessionFromPersistence } from "../../provider-session-import.js";
import { runProviderRefreshActivity } from "../../provider-refresh-deadline.js";
import { runProviderTurn } from "../provider-runner.js";
import {
  checkProviderLaunchAvailable,
  resolveProviderLaunch,
  type ProviderRuntimeSettings,
  type ResolvedProviderLaunch,
} from "../../provider-launch-config.js";
import { renderPromptAttachmentAsText } from "../../prompt-attachments.js";
import { composeSystemPromptParts } from "../../system-prompt.js";
import {
  buildBinaryDiagnosticRows,
  buildCommandResolutionDiagnosticRows,
  formatProviderDiagnostic,
  formatProviderDiagnosticError,
  toDiagnosticErrorMessage,
} from "../diagnostic-utils.js";
import {
  getUserMessageText,
  streamPiHistory,
  type PiCapturedUserMessageEntry,
} from "./history-mapper.js";
import { materializeProviderImage } from "../provider-image-output.js";
import { PiCliRuntime, PiFactoryGoalPreSpawnError } from "./cli-runtime.js";
import { revertPiConversation } from "./rewind.js";
import { assertUnmanagedPiSessionFile } from "./session-goal-guard.js";
import { listPiImportableSessions, readPiImportSessionConfig } from "./session-descriptor.js";
import type { PiRuntime, PiRuntimeSession, PiStartSessionInput } from "./runtime.js";
import type {
  PiAgentSessionEvent,
  PiAgentMessage,
  PiImageContent,
  PiModel,
  PiRpcSlashCommand,
  PiRuntimeEvent,
  PiSessionState,
  PiThinkingLevel,
} from "./rpc-types.js";
import { PiUsagePoller, type PiUsagePollScheduler } from "./usage-poller.js";
import {
  parsePiFactorySessionGoal,
  piFactoryGoalExtensionSource,
  PI_FACTORY_GOAL_COMMAND,
} from "./factory-goal.js";
import { piFactoryRecoveryObservation, piFactoryRecoveryStopReceipt } from "./recovery-goal.js";
import type { NativeGoalRecoveryStopReceipt } from "../../native-goal-recovery.js";
import type { PiFactorySessionGoal } from "./options.js";
import {
  mapToolDetail,
  parseToolArgs,
  parseToolResult,
  resolveToolCallName,
  type PiToolResult,
  type PiTrackedToolCall,
} from "./tool-call-mapper.js";

const PI_PROVIDER = "pi";
const DEFAULT_PI_THINKING_LEVEL: PiThinkingLevel = "medium";
const PI_BINARY_COMMAND = process.env.PI_COMMAND ?? process.env.PI_ACP_PI_COMMAND ?? "pi";
const OPENKALS_PI_TREE_EXTENSION_COMMAND = "openkals_tree";
const OPENKALS_PI_CAPTURE_EXTENSION_COMMAND = "openkals_capture_entries";
const OPENKALS_PI_ENTRY_CAPTURE_MARKER = "OPENKALS_ENTRY_CAPTURE";
const OPENKALS_PI_SUBMITTED_USER_ENTRY_MARKER = "OPENKALS_SUBMITTED_USER_ENTRY";
const OPENKALS_PI_COMMAND_RESULT_MARKER = "OPENKALS_COMMAND_RESULT";
const DEFAULT_PI_EXTENSION_RESULT_TIMEOUT_MS = 30_000;
const QUESTION_RESPONSE_HEADER = "Response";
const QUESTION_COMMENT_HEADER = "Comment";
const PI_ASK_USER_FREEFORM_SENTINEL = "✏️ Type custom response...";
const COMBINED_ASK_USER_METADATA = "ask_user_select_optional_comment";

export const PiProviderParamsSchema = z
  .object({
    sessionDir: z.string().min(1).optional(),
    extensionTimeoutMs: z.number().int().positive().default(DEFAULT_PI_EXTENSION_RESULT_TIMEOUT_MS),
  })
  .strict();

type PiProviderParams = z.infer<typeof PiProviderParamsSchema>;

const PI_HANDLED_BUILTIN_SLASH_COMMANDS: AgentSlashCommand[] = [
  {
    name: "compact",
    description: "Manually compact the session context",
    argumentHint: "[instructions]",
    kind: "command",
  },
  {
    name: "autocompact",
    description: "Toggle automatic context compaction",
    argumentHint: "[on|off|toggle]",
    kind: "command",
  },
];

const PI_UNCONFIRMED_CLEANUP_MESSAGE =
  "Pi tool cleanup is unconfirmed. A shell or external tool may still be running. Inspect and stop that work before retrying.";

function piUnconfirmedCleanupMessage(factoryManaged: boolean): string {
  return factoryManaged
    ? `[PI_FACTORY_GOAL_CLEANUP_UNCONFIRMED] ${PI_UNCONFIRMED_CLEANUP_MESSAGE}`
    : PI_UNCONFIRMED_CLEANUP_MESSAGE;
}

function mapPiCommandKind(source: PiRpcSlashCommand["source"]): AgentSlashCommandKind {
  if (source === "skill") {
    return "skill";
  }
  return "command";
}

function mapPiSlashCommands(
  commands: readonly PiRpcSlashCommand[],
  handledCommands: readonly AgentSlashCommand[] = PI_HANDLED_BUILTIN_SLASH_COMMANDS,
): AgentSlashCommand[] {
  const mappedCommands = new Map<string, AgentSlashCommand>(
    handledCommands.map((command) => [command.name, { ...command }]),
  );
  for (const command of commands) {
    if (command.name.toLowerCase() === PI_FACTORY_GOAL_COMMAND) continue;
    const knownCommand = mappedCommands.get(command.name);
    mappedCommands.set(command.name, {
      name: command.name,
      description: command.description ?? command.source,
      argumentHint: knownCommand?.argumentHint ?? "",
      kind: mapPiCommandKind(command.source),
    });
  }
  return [...mappedCommands.values()];
}

const PI_CAPABILITIES: AgentCapabilityFlags = {
  supportsStreaming: true,
  supportsSessionPersistence: true,
  supportsSessionListing: true,
  supportsDynamicModes: true,
  supportsMcpServers: false,
  supportsReasoningStream: true,
  supportsToolInvocations: true,
  supportsRewindConversation: true,
  supportsRewindFiles: false,
  supportsRewindBoth: false,
};

const PI_THINKING_OPTIONS: ReadonlyArray<{
  id: PiThinkingLevel;
  label: string;
  description: string;
  isDefault?: boolean;
}> = [
  { id: "off", label: "Off", description: "No extra reasoning" },
  { id: "minimal", label: "Minimal", description: "Light reasoning" },
  { id: "low", label: "Low", description: "Faster reasoning" },
  { id: "medium", label: "Medium", description: "Balanced reasoning", isDefault: true },
  { id: "high", label: "High", description: "Deeper reasoning" },
  { id: "xhigh", label: "XHigh", description: "Very deep reasoning" },
  { id: "max", label: "Max", description: "Extreme reasoning" },
] as const;

export interface PiRpcAgentClientOptions {
  logger: Logger;
  runtimeSettings?: ProviderRuntimeSettings;
  providerParams?: unknown;
  runtime?: PiRuntime;
  usagePollScheduler?: PiUsagePollScheduler;
}

interface PiPromptPayload {
  text: string;
  images?: PiImageContent[];
}

interface PiModelReference {
  provider?: string;
  id: string;
}

interface PiPersistenceMetadata {
  cwd?: string;
  model?: string;
  thinkingOptionId?: string;
  modeId?: string;
  systemPrompt?: string;
  nativeIntegrationPolicy?: "explicit-only";
  factoryManagedGoalContext?: boolean;
  factorySessionGoal?: PiFactorySessionGoal;
  factoryGoalOwner?: string;
}

function capabilitiesForClient(): AgentCapabilityFlags {
  return withPiCapabilities(false);
}

function capabilitiesForSession(hasMcpConfig: boolean): AgentCapabilityFlags {
  return withPiCapabilities(hasMcpConfig);
}

interface StartTurnResult {
  turnId: string;
}

interface PiRpcAgentSessionOptions {
  runtimeSession: PiRuntimeSession;
  config: AgentSessionConfig;
  initialState: PiSessionState;
  capabilities: AgentCapabilityFlags;
  currentModeId?: string | null;
  cleanup?: () => void;
  extensionTimeoutMs?: number;
  factoryGoalExtensionPath?: string;
  factoryGoalSecret?: string;
  factorySessionToken?: object;
  logger: Logger;
  usagePollScheduler?: PiUsagePollScheduler;
}

interface PiResumeConfig {
  cwd: string;
  model?: string;
  thinkingOptionId?: string;
  modeId?: string;
  config: AgentSessionConfig;
}

interface PiMcpServerConfig {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  auth?: false;
  oauth?: false;
}

interface PiMcpConfigFile {
  path: string;
  cleanup: () => void;
}

interface PiTempFile {
  path: string;
  cleanup: () => void;
}

interface PiCapturedEntry extends PiCapturedUserMessageEntry {
  parentId: string | null;
}

interface PendingExtensionResult {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface ActiveAskUserDialog {
  allowComment: boolean;
  allowFreeform: boolean;
  allowMultiple: boolean;
}

interface PendingCombinedAskUserResponse {
  comment: string;
  freeform: string | null;
}

interface ExtensionUiMappingOptions {
  provider?: AgentProvider;
  label?: string;
  combineOptionalComment?: boolean;
  allowFreeform?: boolean;
}

interface PiSlashCommandInvocation {
  commandName: string;
  args?: string;
}

type AutoCompactMode = boolean | "toggle" | "unknown";

function normalizePiModelLabel(label: string): string {
  const normalizedLabel = label.trim().replace(/[_\s]+/g, " ");
  const vendorSeparatorIndex = normalizedLabel.indexOf(": ");
  if (vendorSeparatorIndex === -1) {
    return normalizedLabel;
  }

  return normalizedLabel.slice(vendorSeparatorIndex + 2).trim();
}

export function transformPiModels(models: AgentModelDefinition[]): AgentModelDefinition[] {
  return models.map((model) => {
    if (!model.label.includes("/")) {
      return model;
    }

    const segments = model.label.split("/").filter((segment) => segment.length > 0);
    const rawLabel = segments.at(-1);
    if (!rawLabel) {
      return model;
    }

    return {
      ...model,
      label: normalizePiModelLabel(rawLabel),
      description: model.description ?? model.label,
    };
  });
}

function isPiThinkingLevel(value: string | null | undefined): value is PiThinkingLevel {
  return (
    value === "off" ||
    value === "minimal" ||
    value === "low" ||
    value === "medium" ||
    value === "high" ||
    value === "xhigh" ||
    value === "max"
  );
}

function normalizePiThinkingOption(value: string | null | undefined): PiThinkingLevel | null {
  if (!value) {
    return null;
  }
  return isPiThinkingLevel(value) ? value : null;
}

function parseAutoCompactMode(value: string | undefined): AutoCompactMode {
  const mode = (value ?? "toggle").trim().toLowerCase();
  if (mode === "on" || mode === "true" || mode === "enable" || mode === "enabled") {
    return true;
  }
  if (mode === "off" || mode === "false" || mode === "disable" || mode === "disabled") {
    return false;
  }
  if (mode === "toggle") {
    return "toggle";
  }
  return "unknown";
}

function mapThinkingOption(option: (typeof PI_THINKING_OPTIONS)[number]) {
  const mappedOption = {
    id: option.id,
    label: option.label,
    description: option.description,
  };
  if (option.isDefault) {
    return {
      ...mappedOption,
      isDefault: true,
    };
  }
  return mappedOption;
}

function piModelSupportsImageInput(model: PiModel | null | undefined): boolean {
  return model?.input?.includes("image") === true;
}

function renderTextOnlyImageHint(image: { data: string; mimeType: string }): string {
  try {
    const materialized = materializeProviderImage({
      data: image.data,
      mimeType: image.mimeType,
    });
    return `[Image available at: ${materialized.path}]`;
  } catch (error) {
    return `[Image attachment omitted: failed to write local file (${toDiagnosticErrorMessage(error)})]`;
  }
}

function convertPromptInput(
  prompt: AgentPromptInput,
  options: { model: PiModel | null | undefined },
): PiPromptPayload {
  if (typeof prompt === "string") {
    return { text: prompt };
  }

  const textParts: string[] = [];
  const images: PiImageContent[] = [];
  const forwardImages = piModelSupportsImageInput(options.model);

  for (const block of prompt) {
    if (block.type === "text") {
      textParts.push(block.text);
      continue;
    }

    if (block.type === "image") {
      if (forwardImages) {
        images.push({
          type: "image",
          data: block.data,
          mimeType: block.mimeType,
        });
      } else {
        textParts.push(renderTextOnlyImageHint(block));
      }
      continue;
    }

    textParts.push(renderPromptAttachmentAsText(block));
  }

  const payload: PiPromptPayload = {
    text: textParts.join("\n\n"),
  };
  if (images.length > 0) {
    payload.images = images;
  }
  return payload;
}

function parseModelReference(modelId: string | null): PiModelReference | null {
  if (!modelId) {
    return null;
  }
  if (modelId.includes("/")) {
    const [provider, ...rest] = modelId.split("/");
    const id = rest.join("/");
    if (provider && id) {
      return { provider, id };
    }
  }
  if (modelId.includes(":")) {
    const [provider, ...rest] = modelId.split(":");
    const id = rest.join(":");
    if (provider && id) {
      return { provider, id };
    }
  }
  return { id: modelId };
}

function parsePersistenceMetadata(metadata: AgentMetadata | undefined): PiPersistenceMetadata {
  if (!metadata) {
    return {};
  }
  return {
    ...(typeof metadata.cwd === "string" ? { cwd: metadata.cwd } : {}),
    ...(typeof metadata.model === "string" ? { model: metadata.model } : {}),
    ...(typeof metadata.thinkingOptionId === "string"
      ? { thinkingOptionId: metadata.thinkingOptionId }
      : {}),
    ...(typeof metadata.modeId === "string" ? { modeId: metadata.modeId } : {}),
    ...(typeof metadata.systemPrompt === "string" ? { systemPrompt: metadata.systemPrompt } : {}),
    ...(metadata.nativeIntegrationPolicy === "explicit-only"
      ? { nativeIntegrationPolicy: "explicit-only" as const }
      : {}),
    ...(metadata.factoryManagedGoalContext === true ? { factoryManagedGoalContext: true } : {}),
    ...(metadata.factorySessionGoal !== undefined
      ? { factorySessionGoal: parsePiFactorySessionGoal(metadata.factorySessionGoal) }
      : {}),
    ...(typeof metadata.factoryGoalOwner === "string"
      ? { factoryGoalOwner: metadata.factoryGoalOwner }
      : {}),
  };
}

function samePiFactoryGoal(left: PiFactorySessionGoal, right: PiFactorySessionGoal): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function buildResumeConfig(
  metadata: PiPersistenceMetadata,
  overrides: Partial<AgentSessionConfig> | undefined,
  provider: AgentProvider,
): PiResumeConfig {
  const overrideConfig = overrides ?? {};
  const cwd = overrideConfig.cwd ?? metadata.cwd ?? process.cwd();
  const model = overrideConfig.model ?? metadata.model;
  const thinkingOptionId = overrideConfig.thinkingOptionId ?? metadata.thinkingOptionId;
  const modeId = overrideConfig.modeId ?? metadata.modeId;
  const overrideGoal = overrideConfig.providerOptions?.factorySessionGoal;
  if (overrideGoal !== undefined) {
    const parsedOverride = parsePiFactorySessionGoal(overrideGoal);
    if (
      !metadata.factorySessionGoal ||
      !samePiFactoryGoal(parsedOverride, metadata.factorySessionGoal)
    ) {
      throw new Error("Cannot resume Pi with an unverified or mismatched Factory session goal.");
    }
  }
  const providerOptions = {
    ...overrideConfig.providerOptions,
    ...(metadata.factoryManagedGoalContext ? { factoryManagedGoalContext: true } : {}),
    ...(metadata.factorySessionGoal ? { factorySessionGoal: metadata.factorySessionGoal } : {}),
    ...(metadata.factoryGoalOwner ? { factoryGoalOwner: metadata.factoryGoalOwner } : {}),
  };
  return {
    cwd,
    model,
    thinkingOptionId,
    modeId,
    config: {
      ...overrideConfig,
      provider,
      cwd,
      model,
      thinkingOptionId,
      modeId,
      systemPrompt: overrideConfig.systemPrompt ?? metadata.systemPrompt,
      nativeIntegrationPolicy:
        metadata.nativeIntegrationPolicy ?? overrideConfig.nativeIntegrationPolicy,
      ...(Object.keys(providerOptions).length > 0 ? { providerOptions } : {}),
    },
  };
}

function buildResumeStartInput(input: {
  resumeConfig: PiResumeConfig;
  sessionFile: string;
  launchContext: AgentLaunchContext | undefined;
  mcpConfig: PiMcpConfigFile | null;
  openkalsExtension: PiTempFile | null;
}): PiStartSessionInput {
  return {
    cwd: input.resumeConfig.cwd,
    env: input.launchContext?.env,
    session: input.sessionFile,
    model: input.resumeConfig.model,
    thinkingOptionId: normalizePiThinkingOption(input.resumeConfig.thinkingOptionId) ?? undefined,
    mcpConfigPath: input.mcpConfig?.path,
    extensionPaths: input.openkalsExtension ? [input.openkalsExtension.path] : undefined,
    ...piFactoryGoalLaunchOptions(input.resumeConfig.config),
  };
}

function toPiMcpConfig(config: McpServerConfig): PiMcpServerConfig {
  if (config.type === "stdio") {
    return {
      command: config.command,
      ...(config.args ? { args: config.args } : {}),
      ...(config.env ? { env: config.env } : {}),
    };
  }

  return {
    url: config.url,
    ...(config.headers ? { headers: config.headers } : {}),
    auth: false,
    oauth: false,
  };
}

function resolvePiAgentDir(env: Record<string, string> | undefined): string {
  const configured = env?.PI_CODING_AGENT_DIR?.trim() || process.env.PI_CODING_AGENT_DIR?.trim();
  if (!configured) {
    return join(homedir(), ".pi", "agent");
  }
  if (configured === "~") {
    return homedir();
  }
  if (configured.startsWith("~/")) {
    return resolvePath(homedir(), configured.slice(2));
  }
  return resolvePath(configured);
}

function readPiGlobalMcpConfig(env: Record<string, string> | undefined): Record<string, unknown> {
  const globalConfigPath = join(resolvePiAgentDir(env), "mcp.json");
  if (!existsSync(globalConfigPath)) {
    return {};
  }

  let globalConfig: unknown;
  try {
    globalConfig = JSON.parse(readFileSync(globalConfigPath, "utf8")) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error(`Failed to parse Pi MCP config: ${globalConfigPath}`, { cause: error });
    }
    throw error;
  }
  if (!isRecord(globalConfig)) {
    throw new Error(`Pi MCP config must contain a JSON object: ${globalConfigPath}`);
  }
  return globalConfig;
}

function createPiMcpConfigFile(
  servers: Record<string, McpServerConfig>,
  options?: {
    piGlobalConfigEnv?: Record<string, string>;
  },
): PiMcpConfigFile {
  const globalConfig = options?.piGlobalConfigEnv
    ? readPiGlobalMcpConfig(options.piGlobalConfigEnv)
    : {};
  let configuredServers: Record<string, unknown> = {};
  if (isRecord(globalConfig.mcpServers)) {
    configuredServers = globalConfig.mcpServers;
  } else if (isRecord(globalConfig["mcp-servers"])) {
    configuredServers = globalConfig["mcp-servers"];
  }
  const mcpServers: Record<string, unknown> = { ...configuredServers };
  for (const [name, serverConfig] of Object.entries(servers)) {
    mcpServers[name] = toPiMcpConfig(serverConfig);
  }

  const dir = mkdtempSync(join(tmpdir(), "openkals-pi-mcp-"));
  const filePath = join(dir, "mcp.json");
  const mergedConfig: Record<string, unknown> = { ...globalConfig, mcpServers };
  delete mergedConfig["mcp-servers"];
  writeFileSync(filePath, `${JSON.stringify(mergedConfig, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  return {
    path: filePath,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function createPiopenKalsExtensionFile(systemPrompt?: string): PiTempFile {
  const dir = mkdtempSync(join(tmpdir(), "openkals-pi-extension-"));
  const filePath = join(dir, "openkals-integration.mjs");
  writeFileSync(
    filePath,
    `
	function decodePayload(encoded) {
	  return JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
	}

	function readTextContent(content) {
	  if (typeof content === "string") {
	    return content;
	  }
	  if (!Array.isArray(content)) {
	    return "";
	  }
	  return content
	    .filter((part) => part && part.type === "text" && typeof part.text === "string")
	    .map((part) => part.text)
	    .join("\\n\\n");
	}

	function getCapturedUserEntries(ctx) {
	  return ctx.sessionManager
	    .getEntries()
	    .filter((entry) => entry.type === "message" && entry.message?.role === "user")
	    .map(toCapturedUserEntry);
	}

	function toCapturedUserEntry(entry) {
	  return {
	      id: entry.id,
	      parentId: entry.parentId ?? null,
	      text: readTextContent(entry.message.content),
	    };
	}

	function emitEntryCapture(ctx, reason, requestId) {
	  ctx.ui.notify(
	    "${OPENKALS_PI_ENTRY_CAPTURE_MARKER} " +
	      JSON.stringify({ reason, requestId, entries: getCapturedUserEntries(ctx) }),
	    "info",
	  );
	}

	function emitCommandResult(ctx, requestId, result) {
	  ctx.ui.notify(
	    "${OPENKALS_PI_COMMAND_RESULT_MARKER} " + JSON.stringify({ requestId, ...result }),
	    result.ok ? "info" : "error",
	  );
	}

	export default function openkalsIntegration(pi) {
	  const submittedUserMessages = [];

	  function emitSubmittedUserEntries(ctx) {
	    const entries = ctx.sessionManager.getEntries();
	    for (let index = 0; index < submittedUserMessages.length; index += 1) {
	      const message = submittedUserMessages[index];
	      // Pi assigns the entry ID after message_end, then persists this same message object.
	      // Reference equality preserves the exact association even when another extension edits it.
	      const entry = entries.find(
	        (candidate) => candidate.type === "message" && candidate.message === message,
	      );
	      if (!entry) {
	        continue;
	      }
	      submittedUserMessages.splice(index, 1);
	      index -= 1;
	      ctx.ui.notify(
	        "${OPENKALS_PI_SUBMITTED_USER_ENTRY_MARKER} " +
	          JSON.stringify({ entry: toCapturedUserEntry(entry) }),
	        "info",
	      );
	    }
	  }

	  ${
      systemPrompt
        ? `pi.on("before_agent_start", async (event) => ({
	    systemPrompt: event.systemPrompt + "\\n\\n" + ${JSON.stringify(systemPrompt)},
	  }));`
        : ""
    }

	  pi.on("session_start", async (_event, ctx) => {
	    emitEntryCapture(ctx, "session_start");
	  });

	  pi.on("message_end", async (event) => {
	    if (event.message?.role === "user") {
	      submittedUserMessages.push(event.message);
	    }
	  });

	  pi.on("message_start", async (event, ctx) => {
	    if (event.message?.role === "assistant") {
	      emitSubmittedUserEntries(ctx);
	    }
	  });

	  pi.on("turn_end", async (_event, ctx) => {
	    emitSubmittedUserEntries(ctx);
	    emitEntryCapture(ctx, "turn_end");
	  });

	  pi.registerCommand("${OPENKALS_PI_CAPTURE_EXTENSION_COMMAND}", {
	    description: "Internal openKals entry capture bridge",
	    handler: async (args, ctx) => {
	      const payload = decodePayload(args.trim());
	      emitEntryCapture(ctx, "command", payload.requestId);
	    },
	  });

	  pi.registerCommand("${OPENKALS_PI_TREE_EXTENSION_COMMAND}", {
	    description: "Internal openKals tree navigation bridge",
	    handler: async (args, ctx) => {
	      const payload = decodePayload(args.trim());
	      try {
	        const result = await ctx.navigateTree(payload.targetId, { summarize: false });
	        emitEntryCapture(ctx, "tree_navigation");
	        emitCommandResult(ctx, payload.requestId, { ok: true, result });
	      } catch (error) {
	        const message = error instanceof Error ? error.message : String(error);
	        emitCommandResult(ctx, payload.requestId, { ok: false, error: message });
	        throw error;
	      }
	    },
	  });
	}
`.trimStart(),
    "utf8",
  );
  return {
    path: filePath,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function createPiFactoryGoalExtensionFile(goal: PiFactorySessionGoal, secret: string): PiTempFile {
  const dir = mkdtempSync(join(tmpdir(), "openkals-pi-factory-goal-"));
  const filePath = join(dir, "factory-goal.mjs");
  try {
    writeFileSync(filePath, piFactoryGoalExtensionSource(goal, secret), { mode: 0o600 });
    return { path: filePath, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

function combineCleanup(cleanups: Array<(() => void) | undefined>): (() => void) | undefined {
  const activeCleanups = cleanups.filter((cleanup): cleanup is () => void => Boolean(cleanup));
  if (activeCleanups.length === 0) {
    return undefined;
  }
  return () => {
    for (const cleanup of activeCleanups) {
      cleanup();
    }
  };
}

async function failPiFactoryGoalSetup(
  runtimeSession: PiRuntimeSession,
  phase: "setup" | "shutdown" = "setup",
): Promise<never> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<"uncertain">((resolve) => {
    timer = setTimeout(() => resolve("uncertain"), 5_000);
  });
  try {
    await Promise.race([
      runtimeSession.closeWithVerification().catch(() => "uncertain" as const),
      deadline,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
  // Root exit cannot establish that every startup descendant exited.
  // Keep temporary assets and prohibit retry.
  return throwUnconfirmedFactoryGoalCleanup(phase);
}

function throwUnconfirmedFactoryGoalCleanup(phase: "setup" | "shutdown" = "setup"): never {
  const context =
    phase === "shutdown"
      ? "Factory Pi session shutdown could not confirm process-tree cleanup."
      : "Factory Pi goal setup failed and process-tree cleanup could not be confirmed.";
  throw new Error(`[PI_FACTORY_GOAL_CLEANUP_UNCONFIRMED] ${context} Do not retry automatically.`);
}

function hasPiMcpServers(config: AgentSessionConfig): boolean {
  return Object.keys(config.mcpServers ?? {}).length > 0;
}

function piFactoryGoalLaunchOptions(config: AgentSessionConfig): {
  noExtensionDiscovery?: boolean;
  noMcp?: boolean;
  requireFactoryGoalTaskMessages?: boolean;
} {
  const explicit = config.nativeIntegrationPolicy === "explicit-only";
  if (explicit && hasPiMcpServers(config))
    throw new Error("Pi native integration isolation cannot load explicit MCP servers yet");
  const hasSessionGoal = config.providerOptions?.factorySessionGoal !== undefined;
  if (config.providerOptions?.factoryManagedGoalContext !== true && !hasSessionGoal)
    return explicit
      ? { noExtensionDiscovery: true, noMcp: true, requireFactoryGoalTaskMessages: true }
      : {};
  if (hasSessionGoal && config.internal === true) {
    throw new Error("Factory Pi session goals require a persistent Pi session.");
  }
  if (hasSessionGoal && config.systemPrompt?.trim()) {
    throw new Error("Factory Pi session goals do not accept caller-provided system instructions.");
  }
  if (!hasSessionGoal && !config.systemPrompt?.trim()) {
    throw new Error("Factory-managed Pi sessions require their session goal context.");
  }
  if (hasPiMcpServers(config)) {
    throw new Error(
      "Factory-managed Pi goal context cannot safely load required MCP extensions yet. Choose another Factory provider; no Pi configuration was changed.",
    );
  }
  return {
    noExtensionDiscovery: true,
    ...(hasSessionGoal || explicit ? { noMcp: true, requireFactoryGoalTaskMessages: true } : {}),
  };
}

interface PiFactoryGoalControlInput {
  action: "bootstrap" | "read" | "transition" | "recovery";
  allowCreate?: boolean;
  transition?: FactorySessionGoalTransition;
}

function assertPiFactoryGoalCommand(commands: PiRpcSlashCommand[], extensionPath: string): void {
  const command = commands.find((entry) => entry.name === PI_FACTORY_GOAL_COMMAND);
  if (
    !command ||
    command.source !== "extension" ||
    (typeof command.sourceInfo?.path === "string" && command.sourceInfo.path !== extensionPath)
  )
    throw new Error("Factory Pi goal extension is unavailable.");
}

function parsePiFactoryGoalAck(input: {
  value: unknown;
  goal: PiFactorySessionGoal;
  sessionId: string;
  transition?: FactorySessionGoalTransition;
}): FactorySessionGoalState {
  const parsed = z
    .object({
      version: z.literal(1),
      goalId: z.string(),
      generation: z.number().int().nonnegative(),
      objectiveDigest: z.string(),
      sessionId: z.string(),
      status: z.enum(["active", "paused", "blocked", "completed"]),
      revision: z.number().int().nonnegative(),
      visibility: z.literal("branch-visible"),
    })
    .strict()
    .safeParse(input.value);
  if (!parsed.success) throw new Error("Factory Pi goal acknowledgement is malformed.");
  const state = parsed.data;
  const { goal, transition } = input;
  if (
    state.goalId !== goal.goalId ||
    state.generation !== goal.generation ||
    state.objectiveDigest !== goal.objectiveDigest ||
    state.sessionId !== input.sessionId ||
    (transition !== undefined &&
      (state.revision < transition.expectedRevision + 1 ||
        (state.revision === transition.expectedRevision + 1 && state.status !== transition.status)))
  )
    throw new Error("Factory Pi goal acknowledgement did not match this session.");
  return state;
}

function isPiMcpAdapterCommand(command: PiRpcSlashCommand): boolean {
  if (command.source !== "extension" || !/^mcp(?::\d+)?$/.test(command.name)) {
    return false;
  }
  if (!command.sourceInfo) {
    return true;
  }
  return JSON.stringify(command.sourceInfo).includes("pi-mcp-adapter");
}

function withPiCapabilities(supportsMcpServers: boolean): AgentCapabilityFlags {
  return {
    ...PI_CAPABILITIES,
    supportsMcpServers,
  };
}

function isPiRequestAbortError(error: unknown): boolean {
  if (error instanceof Error && error.name === "AbortError") {
    return true;
  }

  return /\brequest was aborted\b|\babort(ed)?\b/i.test(toDiagnosticErrorMessage(error));
}

function resolveThinkingOptionId(
  cachedThinkingOptionId: string | null,
  sessionThinkingLevel: PiThinkingLevel,
): PiThinkingLevel | null {
  const currentThinking = cachedThinkingOptionId ?? sessionThinkingLevel;
  return normalizePiThinkingOption(currentThinking);
}

function modelToId(model: PiModel | null | undefined): string | null {
  return model?.provider && model.id ? `${model.provider}/${model.id}` : null;
}

function piAssistantText(message: Extract<PiAgentMessage, { role: "assistant" }>): string | null {
  const text = message.content
    .flatMap((part) => {
      if (part.type === "text") {
        return [part.text];
      }
      if (part.type === "thinking") {
        return [part.thinking];
      }
      return [];
    })
    .join("\n\n")
    .trim();
  return text.length > 0 ? text : null;
}

function formatPiErrorMessage(message: Extract<PiAgentMessage, { role: "assistant" }>): string {
  const headline = message.errorMessage?.trim() || "Pi turn failed";
  const details = [
    message.stopReason ? `stopReason=${message.stopReason}` : null,
    message.provider && message.model ? `model=${message.provider}/${message.model}` : null,
    message.responseModel ? `responseModel=${message.responseModel}` : null,
    message.responseId ? `responseId=${message.responseId}` : null,
  ].filter((detail): detail is string => detail !== null);
  const partialText = piAssistantText(message);
  if (partialText) {
    details.push(`partial=${JSON.stringify(partialText.slice(0, 500))}`);
  }
  return details.length > 0 ? `${headline} (${details.join(", ")})` : headline;
}

function latestPiErrorMessage(messages: PiAgentMessage[]): string | null {
  const latestAssistant = messages.findLast((message) => message.role === "assistant");
  if (!latestAssistant || !latestAssistant.errorMessage?.trim()) {
    return null;
  }
  return formatPiErrorMessage(latestAssistant);
}

function isPiAbortedTerminalResponse(messages: PiAgentMessage[]): boolean {
  const latestAssistant = messages.findLast((message) => message.role === "assistant");
  return latestAssistant?.stopReason?.toLowerCase() === "aborted";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function parseExtensionMarkerPayload(
  message: string,
  marker: string,
): Record<string, unknown> | null {
  const prefix = `${marker} `;
  if (!message.startsWith(prefix)) {
    return null;
  }
  try {
    const parsed = JSON.parse(message.slice(prefix.length)) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parseCapturedEntries(value: unknown): PiCapturedEntry[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((entry): PiCapturedEntry[] => {
    if (!isRecord(entry)) {
      return [];
    }
    const id = optionalString(entry.id)?.trim();
    const text = optionalString(entry.text);
    if (!id || text === undefined) {
      return [];
    }
    const parentId = entry.parentId === null ? null : optionalString(entry.parentId)?.trim();
    return [
      {
        id,
        parentId: parentId || null,
        text,
      },
    ];
  });
}

function optionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function readActiveAskUserDialog(toolName: string, args: unknown): ActiveAskUserDialog | null {
  if (toolName !== "ask_user" || !isRecord(args)) {
    return null;
  }
  return {
    allowComment: optionalBoolean(args.allowComment) ?? false,
    allowFreeform: optionalBoolean(args.allowFreeform) ?? true,
    allowMultiple: optionalBoolean(args.allowMultiple) ?? false,
  };
}

function isOptionalInputPlaceholder(placeholder: string | undefined): boolean {
  return /\boptional\b|\bskip\b/i.test(placeholder ?? "");
}

function getInputQuestionTitle(title: string | undefined, placeholder: string | undefined): string {
  if (!isOptionalInputPlaceholder(placeholder)) {
    return title ?? "Enter a value";
  }
  if (/\bcomment\b/i.test(`${title ?? ""}\n${placeholder ?? ""}`)) {
    return "Optional comment";
  }
  return "Optional response";
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function isPiAskUserFreeformOption(option: string): boolean {
  return option === PI_ASK_USER_FREEFORM_SENTINEL;
}

function mapExtensionUiRequestToPermission(
  event: Extract<PiRuntimeEvent, { type: "extension_ui_request" }>,
  options: ExtensionUiMappingOptions = {},
): AgentPermissionRequest | null {
  const provider = options.provider ?? PI_PROVIDER;
  const label = options.label ?? "Pi";
  switch (event.method) {
    case "select": {
      const selectOptions = readStringArray(event.options);
      if (options.combineOptionalComment) {
        return buildCombinedAskUserQuestionPermission(event, {
          provider,
          label,
          question: optionalString(event.title) ?? "Select an option",
          options: selectOptions,
          allowFreeform: options.allowFreeform === true,
        });
      }
      return buildExtensionUiQuestionPermission(event, {
        provider,
        label,
        question: optionalString(event.title) ?? "Select an option",
        options: selectOptions,
        multiSelect: false,
      });
    }
    case "input": {
      const placeholder = optionalString(event.placeholder);
      const title = optionalString(event.title);
      const allowEmpty = isOptionalInputPlaceholder(placeholder);
      return buildExtensionUiQuestionPermission(event, {
        provider,
        label,
        question: getInputQuestionTitle(title, placeholder),
        options: [],
        multiSelect: false,
        ...(placeholder ? { placeholder } : {}),
        ...(allowEmpty ? { allowEmpty: true, dismissLabel: "Skip" } : {}),
      });
    }
    case "editor":
      return buildExtensionUiQuestionPermission(event, {
        provider,
        label,
        question: optionalString(event.title) ?? "Edit text",
        options: [],
        multiSelect: false,
      });
    case "confirm":
      return buildExtensionUiQuestionPermission(event, {
        provider,
        label,
        question: [optionalString(event.title), optionalString(event.message)]
          .filter(Boolean)
          .join("\n\n"),
        options: ["Yes", "No"],
        multiSelect: false,
      });
    default:
      return null;
  }
}

function isExtensionUiRequestEvent(
  event: PiRuntimeEvent,
): event is Extract<PiRuntimeEvent, { type: "extension_ui_request" }> {
  return event.type === "extension_ui_request" && typeof event.id === "string";
}

function isProcessExitEvent(
  event: PiRuntimeEvent,
): event is Extract<PiRuntimeEvent, { type: "process_exit" }> {
  return event.type === "process_exit" && typeof event.error === "string";
}

function isPiAgentSessionEvent(event: PiRuntimeEvent): event is PiAgentSessionEvent {
  switch (event.type) {
    case "agent_start":
    case "turn_start":
    case "message_start":
    case "message_end":
    case "message_update":
    case "tool_execution_start":
    case "tool_execution_update":
    case "tool_execution_end":
    case "compaction_start":
    case "compaction_end":
    case "agent_end":
      return true;
    default:
      return false;
  }
}

function buildExtensionUiQuestionPermission(
  event: Extract<PiRuntimeEvent, { type: "extension_ui_request" }>,
  input: {
    provider: AgentProvider;
    label: string;
    question: string;
    options: string[];
    multiSelect: boolean;
    placeholder?: string;
    allowEmpty?: boolean;
    dismissLabel?: string;
  },
): AgentPermissionRequest {
  return {
    id: event.id,
    provider: input.provider,
    name: `${input.label} ${event.method}`,
    kind: "question",
    title: input.question,
    input: {
      questions: [
        {
          question: input.question,
          header: QUESTION_RESPONSE_HEADER,
          options: input.options.map((label) => ({ label })),
          multiSelect: input.multiSelect,
          ...(input.placeholder ? { placeholder: input.placeholder } : {}),
          ...(input.allowEmpty ? { allowEmpty: true } : {}),
          ...(input.dismissLabel ? { dismissLabel: input.dismissLabel } : {}),
        },
      ],
    },
    metadata: {
      extensionUiMethod: event.method,
      answerHeader: QUESTION_RESPONSE_HEADER,
    },
  };
}

function buildCombinedAskUserQuestionPermission(
  event: Extract<PiRuntimeEvent, { type: "extension_ui_request" }>,
  input: {
    provider: AgentProvider;
    label: string;
    question: string;
    options: string[];
    allowFreeform: boolean;
  },
): AgentPermissionRequest {
  const visibleOptions = input.options.filter((option) => !isPiAskUserFreeformOption(option));
  const allowOther = input.allowFreeform || visibleOptions.length !== input.options.length;
  return {
    id: event.id,
    provider: input.provider,
    name: `${input.label} ask_user`,
    kind: "question",
    title: input.question,
    input: {
      questions: [
        {
          question: input.question,
          header: QUESTION_RESPONSE_HEADER,
          options: visibleOptions.map((label) => ({ label })),
          multiSelect: false,
          ...(allowOther ? { allowOther: true } : {}),
        },
        {
          question: "Optional comment",
          header: QUESTION_COMMENT_HEADER,
          options: [],
          multiSelect: false,
          placeholder: "Optional comment (press Enter to skip)...",
          allowEmpty: true,
        },
      ],
    },
    metadata: {
      extensionUiMethod: event.method,
      answerHeader: QUESTION_RESPONSE_HEADER,
      commentHeader: QUESTION_COMMENT_HEADER,
      combinedAskUser: COMBINED_ASK_USER_METADATA,
      selectOptions: visibleOptions,
      ...(allowOther ? { freeformSentinel: PI_ASK_USER_FREEFORM_SENTINEL } : {}),
    },
  };
}

function permissionAnswer(input: AgentMetadata | undefined, header: string): string | null {
  const answers = isRecord(input?.answers) ? input.answers : null;
  if (!answers) {
    return null;
  }
  const answer = answers[header];
  return typeof answer === "string" ? answer : null;
}

function firstPermissionAnswer(input: AgentMetadata | undefined): string | null {
  const answers = isRecord(input?.answers) ? input.answers : null;
  if (!answers) {
    return null;
  }
  const first = Object.values(answers).find((value) => typeof value === "string");
  return typeof first === "string" ? first : null;
}

function isCombinedAskUserPermission(request: AgentPermissionRequest): boolean {
  return request.metadata?.combinedAskUser === COMBINED_ASK_USER_METADATA;
}

function buildCombinedAskUserSelectionResponse(
  request: AgentPermissionRequest,
  response: AgentPermissionResponse,
): {
  uiResponse: { value?: string; cancelled?: boolean };
  pendingResponse: PendingCombinedAskUserResponse | null;
} {
  if (response.behavior === "deny") {
    return { uiResponse: { cancelled: true }, pendingResponse: null };
  }

  const answer = permissionAnswer(response.updatedInput, QUESTION_RESPONSE_HEADER);
  if (answer === null) {
    return { uiResponse: { cancelled: true }, pendingResponse: null };
  }

  const selectOptions = readStringArray(request.metadata?.selectOptions);
  const freeformSentinel = optionalString(request.metadata?.freeformSentinel);
  const isFreeform = Boolean(freeformSentinel) && !selectOptions.includes(answer);
  const comment = permissionAnswer(response.updatedInput, QUESTION_COMMENT_HEADER) ?? "";
  return {
    uiResponse: { value: isFreeform ? freeformSentinel : answer },
    pendingResponse: {
      comment,
      freeform: isFreeform ? answer : null,
    },
  };
}

function buildExtensionUiResponse(
  request: AgentPermissionRequest,
  response: AgentPermissionResponse,
): { value?: string; confirmed?: boolean; cancelled?: boolean } {
  if (response.behavior === "deny") {
    return { cancelled: true };
  }

  const method = optionalString(request.metadata?.extensionUiMethod);
  const answer = firstPermissionAnswer(response.updatedInput);
  if (answer === null) {
    return { cancelled: true };
  }

  if (method === "confirm") {
    return { confirmed: /^yes$/i.test(answer.trim()) };
  }
  return { value: answer };
}

/** Pi catalog rates are USD per million tokens. Omitted prices become zero in
 * Pi's provider composer, so only positive, untiered rates establish pricing. */
function piCatalogTokenPricing(cost: PiModel["cost"]) {
  if (!cost || typeof cost !== "object" || Array.isArray(cost) || cost.tiers !== undefined)
    return undefined;
  const { input, output } = cost;
  if (
    typeof input !== "number" ||
    typeof output !== "number" ||
    !Number.isFinite(input) ||
    !Number.isFinite(output) ||
    input <= 0 ||
    output <= 0
  )
    return undefined;
  return {
    currency: "USD",
    unit: "per-million-tokens",
    source: "provider-catalog",
    input,
    output,
  };
}

function mapPiModel(model: PiModel, provider: AgentProvider): AgentModelDefinition {
  const tokenPricing = piCatalogTokenPricing(model.cost);
  return {
    provider,
    id: `${model.provider}/${model.id}`,
    label: `${model.provider}/${model.name ?? model.id}`,
    description: `${model.provider}/${model.id}`,
    metadata: {
      provider: model.provider,
      modelId: model.id,
      factoryManagedGoalContext: true,
      ...(tokenPricing ? { tokenPricing } : {}),
    },
    thinkingOptions: model.reasoning ? PI_THINKING_OPTIONS.map(mapThinkingOption) : undefined,
    defaultThinkingOptionId: model.reasoning ? DEFAULT_PI_THINKING_LEVEL : undefined,
  };
}

function createRuntime(logger: Logger, runtimeSettings?: ProviderRuntimeSettings): PiRuntime {
  return new PiCliRuntime({
    logger,
    runtimeSettings,
    command: [PI_BINARY_COMMAND],
    commandsRpcName: "get_commands",
  });
}

export class PiRpcAgentSession implements AgentSession {
  readonly provider: AgentProvider;
  readonly capabilities: AgentCapabilityFlags;
  inspectRecoveryGoal?: () => Promise<AgentRecoveryGoalObservation>;
  getRecoveryGoalRevision?: () => string;
  prepareFactoryRecoveryStop?: AgentSession["prepareFactoryRecoveryStop"];

  private readonly subscribers = new Set<(event: AgentStreamEvent) => void>();
  private readonly activeToolCalls = new Map<string, PiTrackedToolCall>();
  private readonly pendingExtensionUiRequests = new Map<string, AgentPermissionRequest>();
  private activeAskUserDialog: ActiveAskUserDialog | null = null;
  private pendingCombinedAskUserResponse: PendingCombinedAskUserResponse | null = null;
  private activeTurnId: string | null = null;
  private activeClientMessageId: string | null = null;
  private activeAssistantMessageId: string | null = null;
  private activeTurnStarted = false;
  private activeNoTurnPromptText: string | null = null;
  private readonly pendingNoTurnOutputs: Array<{ turnId: string; message: string }> = [];
  private activePromptRequestId: string | null = null;
  private readonly pendingPromptResults = new Map<string, boolean>();
  private lastKnownThinkingOptionId: string | null;
  currentLeafOverrideId: string | null | undefined;
  private readonly capturedUserEntries: PiCapturedEntry[] = [];
  private readonly capturedUserEntriesById = new Map<string, PiCapturedEntry>();
  private readonly pendingExtensionResults = new Map<string, PendingExtensionResult>();
  private outOfBandCompactionEmit: ((event: AgentStreamEvent) => void) | null = null;
  private outOfBandCompactionStarted = false;
  private outOfBandCompactionCompleted = false;
  private commandCache: AgentSlashCommand[] | null = null;
  private state: PiSessionState;
  private readonly currentModeId: string | null;
  private readonly logger: Logger;
  private readonly usagePoller: PiUsagePoller;
  private closed = false;
  private closePromise: Promise<void> | null = null;
  private runtimeCleanupUnconfirmed = false;
  private verifyingFactoryGoal = false;
  private factoryGoalUnexpectedAgentStart = false;
  private factoryGoalVerificationGeneration = 0;
  private factoryRecoveryEpoch = 0;
  private factoryRecoveryNativeRevision: number | undefined;
  private factoryRecoveryStop:
    | { key: string; receipt: NativeGoalRecoveryStopReceipt; state: FactorySessionGoalState }
    | undefined;
  // Pi reports an aborted OpenAI Responses stream before the abort RPC resolves.
  // Keep the turn active until that RPC acknowledges the user-requested cancellation.
  private interruptingTurnId: string | null = null;
  private lastInterruptedTurnId: string | null = null;
  private interruptedTerminalError: { turnId: string; error: string } | null = null;

  constructor(options: PiRpcAgentSessionOptions) {
    this.#runtimeSession = options.runtimeSession;
    this.#config = options.factorySessionToken
      ? { ...options.config, providerOptions: structuredClone(options.config.providerOptions) }
      : options.config;
    this.state = options.initialState;
    this.capabilities = options.capabilities;
    this.provider = PI_PROVIDER;
    this.currentModeId = options.currentModeId ?? null;
    this.cleanup = options.cleanup;
    this.#factoryGoalExtensionPath = options.factoryGoalExtensionPath;
    this.#factoryGoalSecret = options.factoryGoalSecret;
    this.#factorySessionToken = options.factorySessionToken;
    if (
      this.#factorySessionToken &&
      this.#config.providerOptions?.factorySessionGoal !== undefined
    ) {
      this.getRecoveryGoalRevision = () =>
        JSON.stringify([this.state.sessionId, this.factoryRecoveryEpoch]);
      this.inspectRecoveryGoal = () => this.inspectFactoryRecoveryGoal();
      this.prepareFactoryRecoveryStop = (input, token, admission) =>
        this.pauseFactoryRecoveryGoal(input, token, admission);
    }
    this.lastKnownThinkingOptionId =
      normalizePiThinkingOption(options.config.thinkingOptionId) ??
      this.state.thinkingLevel ??
      null;
    this.extensionTimeoutMs = options.extensionTimeoutMs ?? DEFAULT_PI_EXTENSION_RESULT_TIMEOUT_MS;
    this.logger = options.logger;
    this.usagePoller = new PiUsagePoller({
      scheduler: options.usagePollScheduler,
      readStats: () => this.#runtimeSession.getSessionStats(),
      onUsage: (usage, turnId) => {
        this.#emit({
          type: "usage_updated",
          provider: this.provider,
          usage,
          ...(turnId === undefined ? {} : { turnId }),
        });
      },
      onPollError: (error) => {
        this.logger.debug({ err: error }, "Pi context usage poll failed");
      },
    });

    this.#runtimeSession.onEvent((event) => {
      if (this.verifyingFactoryGoal && event.type === "agent_start") {
        this.factoryGoalUnexpectedAgentStart = true;
        return;
      }
      this.#handleRuntimeEvent(event);
    });
  }

  readonly #runtimeSession: PiRuntimeSession;
  readonly #config: AgentSessionConfig;
  private readonly cleanup?: () => void;
  private readonly extensionTimeoutMs: number;
  readonly #factoryGoalExtensionPath: string | undefined;
  readonly #factoryGoalSecret: string | undefined;
  readonly #factorySessionToken: object | undefined;

  #assertFactorySessionToken(token?: object): void {
    if (this.#factorySessionToken && token !== this.#factorySessionToken)
      throw new Error("Factory Pi session control requires its manager capability.");
  }

  #assertRuntimeCleanupConfirmed(): void {
    if (this.runtimeCleanupUnconfirmed)
      throw new Error(piUnconfirmedCleanupMessage(this.#factorySessionToken !== undefined));
  }

  get id(): string | null {
    return this.state.sessionId;
  }

  async run(prompt: AgentPromptInput, options?: AgentRunOptions): Promise<AgentRunResult> {
    return runProviderTurn({
      prompt,
      runOptions: options,
      startTurn: (p, o) => this.startTurn(p, o),
      subscribe: (callback) => this.subscribe(callback),
      getSessionId: () => this.state.sessionId,
      reduceFinalText: ({ current, item }) =>
        item.type === "assistant_message" ? `${current}${item.text}` : current,
    });
  }

  async startTurn(prompt: AgentPromptInput, options?: AgentRunOptions): Promise<StartTurnResult> {
    this.#assertFactorySessionToken(options?.factorySessionToken);
    this.#assertRuntimeCleanupConfirmed();
    if (this.activeTurnId || this.verifyingFactoryGoal) {
      throw new Error("A Pi turn is already active");
    }

    const payload = convertPromptInput(prompt, { model: this.state.model });
    if (this.#factorySessionToken) await this.#checkFactoryGoalBeforeTurn(payload.text, options);
    this.#assertRuntimeCleanupConfirmed();
    if (this.closed) throw new Error("Pi session is closed");
    // A goal control request can begin between the awaited check above and
    // this continuation. Never start a model turn while it is in progress.
    if (this.activeTurnId || this.verifyingFactoryGoal) {
      throw new Error("A Pi turn or Factory goal control is already active");
    }
    options?.factoryWorkAdmission?.();

    const turnId = randomUUID();
    this.activeTurnId = turnId;
    this.usagePoller.startTurn();
    this.lastInterruptedTurnId = null;
    this.activeClientMessageId = options?.clientMessageId ?? null;
    this.activeAssistantMessageId = null;
    this.activeTurnStarted = false;
    this.activePromptRequestId = null;
    this.#clearNoTurnBuffers();
    this.activeNoTurnPromptText = payload.text;
    const shouldProbeForNoTurnPrompt = this.#parseSlashCommandInput(payload.text) !== null;

    void (async () => {
      try {
        const ack = await this.#runtimeSession.prompt(payload.text, payload.images);
        this.activePromptRequestId = ack.requestId ?? null;
        const correlatedResult = ack.requestId
          ? this.pendingPromptResults.get(ack.requestId)
          : undefined;
        if (ack.requestId) {
          this.pendingPromptResults.delete(ack.requestId);
        }
        const agentInvoked = correlatedResult ?? ack.agentInvoked;
        if (agentInvoked === false) {
          await this.#completeNoTurnPrompt(turnId);
          return;
        }
        if (agentInvoked === undefined && shouldProbeForNoTurnPrompt) {
          await this.#completePromptIfHandledWithoutTurn(turnId);
        }
      } catch (error) {
        if (this.activeTurnId !== turnId) {
          return;
        }
        this.usagePoller.stopTurn();
        this.activeTurnId = null;
        this.activeClientMessageId = null;
        this.activeTurnStarted = false;
        this.activeAssistantMessageId = null;
        this.#clearNoTurnBuffers();
        if (isPiRequestAbortError(error)) {
          this.#emit({
            type: "turn_canceled",
            provider: this.provider,
            turnId,
            reason: toDiagnosticErrorMessage(error),
          });
          return;
        }
        this.#emit({
          type: "turn_failed",
          provider: this.provider,
          turnId,
          error: toDiagnosticErrorMessage(error),
        });
      }
    })();

    return { turnId };
  }

  async #checkFactoryGoalBeforeTurn(text: string, options?: AgentRunOptions): Promise<void> {
    if (/^\s*\/openkals_factory_goal_v1(?=\s|$)/i.test(text))
      throw new Error("Factory Pi goal controls are reserved for the host.");
    let current: FactorySessionGoalState;
    try {
      current = await this.getFactorySessionGoal(
        options?.factorySessionToken,
        options?.factoryWorkAdmission,
      );
    } catch {
      return await this.failFactoryGoalSetup(options?.factorySessionToken);
    }
    if (current.status !== "active")
      throw new Error("Factory Pi goal is not active; work cannot start.");
  }

  /** An acknowledgement confirms branch visibility, not pre-conversation disk durability. */
  async verifyFactorySessionGoal(allowCreate: boolean, requireActive = false): Promise<void> {
    const result = await this.#factoryGoalCommand({
      action: allowCreate ? "bootstrap" : "read",
      allowCreate,
    });
    if (requireActive && result.status !== "active") {
      throw new Error("Factory Pi goal is not active; work cannot start.");
    }
  }

  async getFactorySessionGoal(
    factorySessionToken?: object,
    admission?: () => void,
  ): Promise<FactorySessionGoalState> {
    this.#assertFactorySessionToken(factorySessionToken);
    return this.#factoryGoalCommand({ action: "read" }, admission);
  }

  async transitionFactorySessionGoal(
    transition: FactorySessionGoalTransition,
    factorySessionToken?: object,
    admission?: () => void,
  ): Promise<FactorySessionGoalState> {
    this.#assertFactorySessionToken(factorySessionToken);
    return this.#factoryGoalCommand({ action: "transition", transition }, admission);
  }

  private async inspectFactoryRecoveryGoal(): Promise<AgentRecoveryGoalObservation> {
    let observation: AgentRecoveryGoalObservation | undefined;
    try {
      const goal = parsePiFactorySessionGoal(this.#config.providerOptions?.factorySessionGoal);
      await this.#factoryGoalCommand({ action: "recovery" }, undefined, (state, raw) => {
        observation = piFactoryRecoveryObservation(
          goal,
          state,
          raw,
          this.getRecoveryGoalRevision!(),
        );
      });
    } catch (error) {
      this.logger.debug({ err: error }, "Managed Pi recovery goal evidence unavailable");
    }
    return observation ?? { kind: "not_recorded", revision: this.getRecoveryGoalRevision!() };
  }

  private async pauseFactoryRecoveryGoal(
    input: FactoryRecoveryStopInput,
    token: object,
    admission: () => void,
  ): Promise<FactorySessionGoalState> {
    this.#assertFactorySessionToken(token);
    admission();
    const key = JSON.stringify([
      input.goalId,
      input.generation,
      input.sessionId,
      input.expectedRevision,
      input.commandId,
      input.recoveryRevision,
    ]);
    const state = await this.getFactorySessionGoal(token, admission);
    if (
      state.sessionId !== input.sessionId ||
      state.goalId !== input.goalId ||
      state.generation !== input.generation
    )
      throw new Error("The recovery pause does not match this Factory Pi source.");
    const previous = this.factoryRecoveryStop;
    if (previous) {
      const after = await this.inspectFactoryRecoveryGoal();
      admission();
      if (
        previous.key !== key ||
        state.status !== "paused" ||
        state.revision !== previous.state.revision ||
        after.kind !== "recorded" ||
        JSON.stringify(after.goal) !== JSON.stringify(previous.receipt.after.goal)
      )
        throw new Error("The recorded Factory Pi recovery pause is no longer current.");
      return previous.state;
    }
    if (state.status !== "active" || state.revision !== input.expectedRevision)
      throw new Error("Factory Pi recovery cannot reopen a stopped or changed goal.");
    const before = await this.inspectFactoryRecoveryGoal();
    admission();
    if (
      before.kind !== "recorded" ||
      before.goal.status !== "active" ||
      before.revision !== input.recoveryRevision
    )
      throw new Error("Factory Pi recovery requires current recorded goal usage.");
    const idle = await this.#runtimeSession.getState();
    admission();
    if (
      idle.isStreaming ||
      idle.isCompacting ||
      idle.pendingMessageCount !== 0 ||
      idle.sessionId !== input.sessionId ||
      this.getRecoveryGoalRevision!() !== input.recoveryRevision
    )
      throw new Error("Factory Pi work changed before its recovery pause.");
    const paused = await this.transitionFactorySessionGoal(
      {
        goalId: input.goalId,
        generation: input.generation,
        expectedRevision: input.expectedRevision,
        commandId: input.commandId,
        status: "paused",
      },
      token,
      admission,
    );
    const after = await this.inspectFactoryRecoveryGoal();
    admission();
    this.factoryRecoveryStop = {
      key,
      state: paused,
      receipt: piFactoryRecoveryStopReceipt({ input, before, after, paused }),
    };
    return paused;
  }

  private observeFactoryRecoveryState(
    action: PiFactoryGoalControlInput["action"],
    goal: FactorySessionGoalState,
    state: PiSessionState,
    evidence: unknown,
    capture?: (state: FactorySessionGoalState, raw: unknown) => void,
  ): void {
    if (
      this.factoryRecoveryNativeRevision !== undefined &&
      this.factoryRecoveryNativeRevision !== goal.revision
    )
      this.factoryRecoveryEpoch++;
    this.factoryRecoveryNativeRevision = goal.revision;
    if (action !== "recovery") return;
    if (
      state.isCompacting ||
      state.pendingMessageCount !== 0 ||
      state.sessionId !== this.state.sessionId
    )
      throw new Error("Managed Pi recovery requires a matching idle session with no queued work.");
    capture?.(goal, evidence);
  }

  async #factoryGoalCommand(
    commandInput: PiFactoryGoalControlInput,
    admission?: () => void,
    recoveryEvidence?: (state: FactorySessionGoalState, raw: unknown) => void,
  ): Promise<FactorySessionGoalState> {
    this.#assertRuntimeCleanupConfirmed();
    const rawGoal = this.#config.providerOptions?.factorySessionGoal;
    if (rawGoal === undefined) throw new Error("This Pi session has no Factory-managed goal.");
    if (this.verifyingFactoryGoal || this.activeTurnId || this.closed) {
      throw new Error("Factory Pi goal verification cannot start while the session is busy.");
    }
    const goal = parsePiFactorySessionGoal(rawGoal);
    if (!this.#factoryGoalExtensionPath || !this.#factoryGoalSecret)
      throw new Error("Factory Pi goal extension is missing.");
    if (commandInput.action === "transition") this.factoryRecoveryEpoch++;
    const generation = ++this.factoryGoalVerificationGeneration;
    this.verifyingFactoryGoal = true;
    this.factoryGoalUnexpectedAgentStart = false;
    const isCurrent = () => !this.closed && this.factoryGoalVerificationGeneration === generation;
    const requestId = randomUUID();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error("Factory Pi goal verification timed out.")),
        this.extensionTimeoutMs,
      );
    });
    try {
      return await Promise.race([
        (async () => {
          const commands = await this.#runtimeSession.getCommands();
          if (!isCurrent()) throw new Error("Factory Pi goal verification was canceled.");
          assertPiFactoryGoalCommand(commands, this.#factoryGoalExtensionPath!);
          admission?.();
          const resultPromise = this.#waitForExtensionResult(requestId).then(
            (result) => ({ ok: true as const, result }),
            (error: unknown) => ({ ok: false as const, error }),
          );
          const payload = Buffer.from(
            JSON.stringify({ requestId, secret: this.#factoryGoalSecret, ...commandInput }),
          ).toString("base64url");
          const ack = await this.#runtimeSession.prompt(`/${PI_FACTORY_GOAL_COMMAND} ${payload}`);
          if (!isCurrent() || ack.agentInvoked === true || this.factoryGoalUnexpectedAgentStart) {
            throw new Error("Factory Pi goal verification unexpectedly started an agent turn.");
          }
          const response = await resultPromise;
          if (!response.ok) throw response.error;
          if (!isCurrent()) throw new Error("Factory Pi goal verification was canceled.");
          const recovery =
            commandInput.action === "recovery" &&
            isRecord(response.result) &&
            "state" in response.result
              ? response.result
              : null;
          const result = parsePiFactoryGoalAck({
            value: commandInput.action === "recovery" ? recovery?.state : response.result,
            goal,
            sessionId: this.state.sessionId,
            transition: commandInput.transition,
          });
          const state = await this.#runtimeSession.getState();
          if (this.factoryGoalUnexpectedAgentStart) {
            throw new Error("Factory Pi goal command unexpectedly started an agent turn.");
          }
          if (!isCurrent() || state.isStreaming) {
            throw new Error("Factory Pi goal verification did not remain idle.");
          }
          admission?.();
          this.observeFactoryRecoveryState(
            commandInput.action,
            result,
            state,
            recovery?.recovery,
            recoveryEvidence,
          );
          return result;
        })(),
        deadline,
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      this.#rejectExtensionResult(requestId, new Error("Factory Pi goal verification ended."));
      this.factoryGoalVerificationGeneration++;
      this.verifyingFactoryGoal = false;
    }
  }

  /** A failed goal handshake must never leave this session usable. */
  async failFactoryGoalSetup(factorySessionToken?: object): Promise<never> {
    this.#assertFactorySessionToken(factorySessionToken);
    this.runtimeCleanupUnconfirmed = true;
    this.closed = true;
    this.factoryGoalVerificationGeneration++;
    this.usagePoller.close();
    this.#rejectAllExtensionResults(new Error("Factory Pi goal setup stopped."));
    return await failPiFactoryGoalSetup(this.#runtimeSession);
  }

  subscribe(callback: (event: AgentStreamEvent) => void): () => void {
    this.subscribers.add(callback);
    return () => {
      this.subscribers.delete(callback);
    };
  }

  async *streamHistory(): AsyncGenerator<AgentStreamEvent> {
    await this.#requestEntryCapture("history");
    yield* streamPiHistory(
      this.provider,
      await this.#runtimeSession.getMessages(),
      this.capturedUserEntries,
      {
        suppressFactoryGoalContext: this.#config.providerOptions?.factorySessionGoal !== undefined,
      },
    );
  }

  async getRuntimeInfo(): Promise<AgentRuntimeInfo> {
    await this.#refreshState();
    return {
      provider: this.provider,
      sessionId: this.state.sessionId,
      model: modelToId(this.state.model),
      thinkingOptionId: resolveThinkingOptionId(
        this.lastKnownThinkingOptionId,
        this.state.thinkingLevel,
      ),
      modeId: this.currentModeId,
    };
  }

  async getAvailableModes(): Promise<AgentMode[]> {
    return [];
  }

  async getCurrentMode(): Promise<string | null> {
    return this.currentModeId;
  }

  async setMode(_modeId: string): Promise<void | AgentProviderNotice> {
    throw new Error("Pi does not expose selectable modes");
  }

  getPendingPermissions(): AgentPermissionRequest[] {
    return [...this.pendingExtensionUiRequests.values()];
  }

  async respondToPermission(requestId: string, response: AgentPermissionResponse): Promise<void> {
    this.#assertFactorySessionToken();
    this.#assertRuntimeCleanupConfirmed();
    const request = this.pendingExtensionUiRequests.get(requestId);
    if (!request) {
      throw new Error(`No pending permission request with id '${requestId}'`);
    }
    this.pendingExtensionUiRequests.delete(requestId);

    if (isCombinedAskUserPermission(request)) {
      const combined = buildCombinedAskUserSelectionResponse(request, response);
      this.pendingCombinedAskUserResponse = combined.pendingResponse;
      this.#runtimeSession.respondToExtensionUiRequest(requestId, combined.uiResponse);
    } else {
      this.#runtimeSession.respondToExtensionUiRequest(
        requestId,
        buildExtensionUiResponse(request, response),
      );
    }
    this.#emit({
      type: "permission_resolved",
      provider: this.provider,
      requestId,
      resolution: response,
      turnId: this.#currentTurnIdForEvent(),
    });
  }

  describePersistence(): AgentPersistenceHandle | null {
    const observedTree = this.#runtimeSession.describeProcessTree?.();
    return {
      provider: this.provider,
      sessionId: this.state.sessionId,
      nativeHandle: this.state.sessionFile,
      metadata: {
        cwd: this.#config.cwd,
        ...(observedTree ? { runtimeObservedProcessTree: observedTree } : {}),
        ...(this.runtimeCleanupUnconfirmed ? { runtimeCleanupUnconfirmed: true } : {}),
        ...(this.factoryRecoveryStop
          ? { recoveryGoalStopReceipt: this.factoryRecoveryStop.receipt }
          : {}),
        ...(this.#config.model ? { model: this.#config.model } : {}),
        ...(this.#config.thinkingOptionId
          ? { thinkingOptionId: this.#config.thinkingOptionId }
          : {}),
        ...(this.currentModeId ? { modeId: this.currentModeId } : {}),
        ...(this.#config.systemPrompt ? { systemPrompt: this.#config.systemPrompt } : {}),
        ...(this.#config.nativeIntegrationPolicy
          ? { nativeIntegrationPolicy: this.#config.nativeIntegrationPolicy }
          : {}),
        ...(this.#config.providerOptions?.factoryManagedGoalContext === true
          ? { factoryManagedGoalContext: true }
          : {}),
        ...(this.#config.providerOptions?.factorySessionGoal !== undefined
          ? {
              factorySessionGoal: parsePiFactorySessionGoal(
                this.#config.providerOptions.factorySessionGoal,
              ),
            }
          : {}),
        ...(typeof this.#config.providerOptions?.factoryGoalOwner === "string"
          ? { factoryGoalOwner: this.#config.providerOptions.factoryGoalOwner }
          : {}),
      },
    };
  }

  subscribePersistence(callback: () => void): () => void {
    return this.#runtimeSession.onProcessTreeChanged?.(callback) ?? (() => undefined);
  }

  async interrupt(factorySessionToken?: object): Promise<void> {
    this.#assertFactorySessionToken(factorySessionToken);
    this.#assertRuntimeCleanupConfirmed();
    if (this.verifyingFactoryGoal) {
      this.factoryGoalVerificationGeneration++;
      this.#rejectAllExtensionResults(new Error("Factory Pi goal verification was canceled."));
      return;
    }
    const turnId = this.activeTurnId;
    if (turnId) {
      this.interruptingTurnId = turnId;
      this.lastInterruptedTurnId = turnId;
    }
    try {
      await this.#runtimeSession.abort();
    } catch (error) {
      if (this.interruptingTurnId === turnId) {
        this.interruptingTurnId = null;
      }
      if (this.interruptedTerminalError?.turnId === turnId) {
        const terminalError = this.interruptedTerminalError;
        this.interruptedTerminalError = null;
        this.usagePoller.stopTurn();
        this.activeTurnId = null;
        this.activeClientMessageId = null;
        this.activeTurnStarted = false;
        this.activeAssistantMessageId = null;
        this.#clearNoTurnBuffers();
        this.#emit({
          type: "turn_failed",
          provider: this.provider,
          turnId,
          error: terminalError.error,
        });
      }
      throw error;
    }
    if (turnId && this.activeTurnId === turnId) {
      this.usagePoller.stopTurn();
      this.activeTurnId = null;
      this.activeClientMessageId = null;
      this.activeTurnStarted = false;
      this.activeAssistantMessageId = null;
      this.#clearNoTurnBuffers();
      this.#emit({
        type: "turn_canceled",
        provider: this.provider,
        reason: "interrupted",
        turnId,
      });
    }
    if (this.interruptingTurnId === turnId) {
      this.interruptingTurnId = null;
    }
    if (this.interruptedTerminalError?.turnId === turnId) {
      this.interruptedTerminalError = null;
    }
  }

  async revertConversation(input: { messageId: string }): Promise<void> {
    this.#assertFactorySessionToken();
    this.#assertRuntimeCleanupConfirmed();
    if (this.activeTurnId) {
      throw new Error("Cannot rewind the Pi conversation while a turn is active");
    }
    await this.#refreshState().catch(() => undefined);
    await this.#requestEntryCapture("rewind");
    const targetEntry = this.capturedUserEntriesById.get(input.messageId);
    if (!targetEntry) {
      throw new Error(`Pi rewind target ${input.messageId} was not found in captured tree entries`);
    }
    await revertPiConversation({
      messageId: input.messageId,
      navigator: {
        navigateTree: (treeEntryId) => this.#runPiTreeExtensionCommand(treeEntryId),
      },
    });
    this.currentLeafOverrideId = targetEntry.parentId;
    this.activeToolCalls.clear();
  }

  async #runPiTreeExtensionCommand(targetId: string): Promise<unknown> {
    const requestId = randomUUID();
    const resultPromise = this.#waitForExtensionResult(requestId);
    const payload = Buffer.from(JSON.stringify({ targetId, requestId })).toString("base64url");
    await this.#runtimeSession.prompt(`/${OPENKALS_PI_TREE_EXTENSION_COMMAND} ${payload}`);
    return await resultPromise;
  }

  async close(factorySessionToken?: object): Promise<void> {
    this.#assertFactorySessionToken(factorySessionToken);
    if (this.closePromise) return this.closePromise;
    if (this.runtimeCleanupUnconfirmed) {
      this.closed = true;
      this.usagePoller.close();
      this.#rejectAllExtensionResults(new Error(PI_UNCONFIRMED_CLEANUP_MESSAGE));
      if (this.#factorySessionToken) return throwUnconfirmedFactoryGoalCleanup("shutdown");
      throw new Error(PI_UNCONFIRMED_CLEANUP_MESSAGE);
    }
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.factoryGoalVerificationGeneration++;
    this.#rejectAllExtensionResults(new Error("Pi session closed"));
    this.usagePoller.close();
    // A verified managed session uses the same inspect-before-EOF shutdown as
    // an ordinary session. Failed setup retains its separate abandonment path.
    this.closePromise = this.#closeRuntime();
    return this.closePromise;
  }

  async #closeRuntime(): Promise<void> {
    try {
      await this.#runtimeSession.close();
    } catch (error) {
      this.runtimeCleanupUnconfirmed = true;
      throw new Error(piUnconfirmedCleanupMessage(this.#factorySessionToken !== undefined), {
        cause: error,
      });
    } finally {
      this.#rejectAllExtensionResults(new Error("Pi session closed"));
      if (!this.runtimeCleanupUnconfirmed) this.cleanup?.();
    }
  }

  async listCommands(): Promise<AgentSlashCommand[]> {
    if (this.commandCache) {
      return this.commandCache;
    }
    const commands = await this.#runtimeSession.getCommands();
    const mappedCommands = mapPiSlashCommands(commands);
    return mappedCommands;
  }

  tryHandleOutOfBand(
    prompt: AgentPromptInput,
  ): { run(ctx: { emit: (event: AgentStreamEvent) => void }): Promise<void> } | null {
    this.#assertFactorySessionToken();
    this.#assertRuntimeCleanupConfirmed();
    if (typeof prompt !== "string") {
      return null;
    }
    const parsed = this.#parseSlashCommandInput(prompt);
    if (!parsed) {
      return null;
    }
    const commandName = parsed.commandName.toLowerCase();
    if (commandName === "compact") {
      return {
        run: async ({ emit }) => {
          await this.#executeCompactCommand(parsed.args, emit);
        },
      };
    }
    if (commandName === "autocompact") {
      return {
        run: async ({ emit }) => {
          await this.#executeAutoCompactCommand(parsed.args, emit);
        },
      };
    }
    return null;
  }

  async setModel(modelId: string | null): Promise<void> {
    this.#assertFactorySessionToken();
    this.#assertRuntimeCleanupConfirmed();
    const parsedReference = parseModelReference(modelId);
    if (!parsedReference) {
      return;
    }
    if (!parsedReference.provider) {
      throw new Error(`Pi model id must include a provider: ${modelId}`);
    }

    const model = await this.#runtimeSession.setModel(parsedReference.provider, parsedReference.id);
    this.state = {
      ...this.state,
      model,
    };
    this.#config.model = `${model.provider}/${model.id}`;
  }

  async setThinkingOption(thinkingOptionId: string | null): Promise<void> {
    this.#assertFactorySessionToken();
    this.#assertRuntimeCleanupConfirmed();
    const thinkingLevel = normalizePiThinkingOption(thinkingOptionId) ?? DEFAULT_PI_THINKING_LEVEL;
    await this.#runtimeSession.setThinkingLevel(thinkingLevel);
    this.lastKnownThinkingOptionId = thinkingLevel;
    this.#config.thinkingOptionId = thinkingLevel;
    this.state = {
      ...this.state,
      thinkingLevel,
    };
  }

  #emit(event: AgentStreamEvent): void {
    for (const subscriber of this.subscribers) {
      subscriber(event);
    }
  }

  #currentTurnIdForEvent(): string | undefined {
    return this.activeTurnId ?? undefined;
  }

  async #completeNoTurnPrompt(turnId: string): Promise<void> {
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    if (this.activeTurnId !== turnId || this.activeTurnStarted) {
      return;
    }
    this.#emitBufferedNoTurnOutputs(turnId);
    this.#completeTurn(turnId, []);
  }

  async #completePromptIfHandledWithoutTurn(turnId: string): Promise<void> {
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });

    let runtimeState: PiSessionState;
    try {
      runtimeState = await this.#runtimeSession.getState();
    } catch (error) {
      if (this.activeTurnId === turnId && !this.activeTurnStarted) {
        throw error;
      }
      return;
    }
    this.state = runtimeState;

    if (this.activeTurnId !== turnId || this.activeTurnStarted || runtimeState.isStreaming) {
      return;
    }

    this.#emitBufferedNoTurnOutputs(turnId);
    this.#completeTurn(turnId, []);
  }

  #clearNoTurnBuffers(): void {
    this.activeNoTurnPromptText = null;
    this.activePromptRequestId = null;
    this.pendingNoTurnOutputs.splice(0, this.pendingNoTurnOutputs.length);
  }

  #emitBufferedNoTurnOutputs(turnId: string): void {
    const promptText = this.activeNoTurnPromptText;
    const outputs = this.pendingNoTurnOutputs.filter((output) => output.turnId === turnId);
    this.#clearNoTurnBuffers();
    if (promptText) {
      this.#emit({
        type: "timeline",
        provider: this.provider,
        turnId,
        item: {
          type: "user_message",
          text: promptText,
          ...(this.activeClientMessageId ? { clientMessageId: this.activeClientMessageId } : {}),
        },
      });
    }
    for (const output of outputs) {
      this.#emit({
        type: "timeline",
        provider: this.provider,
        turnId,
        item: {
          type: "assistant_message",
          text: output.message,
        },
      });
    }
  }

  #bufferNoTurnOutput(message: string): void {
    if (!this.activeTurnId || this.activeTurnStarted) {
      return;
    }
    this.pendingNoTurnOutputs.push({ turnId: this.activeTurnId, message });
  }

  #parseSlashCommandInput(text: string): PiSlashCommandInvocation | null {
    const trimmed = text.trim();
    if (!trimmed.startsWith("/") || trimmed.length <= 1) {
      return null;
    }
    const withoutPrefix = trimmed.slice(1);
    const firstWhitespaceIdx = withoutPrefix.search(/\s/);
    const commandName =
      firstWhitespaceIdx === -1 ? withoutPrefix : withoutPrefix.slice(0, firstWhitespaceIdx);
    if (!commandName || commandName.includes("/")) {
      return null;
    }
    const rawArgs =
      firstWhitespaceIdx === -1 ? "" : withoutPrefix.slice(firstWhitespaceIdx + 1).trim();
    return rawArgs.length > 0 ? { commandName, args: rawArgs } : { commandName };
  }

  async #executeCompactCommand(
    customInstructions: string | undefined,
    emit: (event: AgentStreamEvent) => void,
  ): Promise<void> {
    if (this.outOfBandCompactionEmit) {
      throw new Error("A Pi compact command is already running");
    }
    this.outOfBandCompactionEmit = emit;
    this.outOfBandCompactionStarted = false;
    this.outOfBandCompactionCompleted = false;
    try {
      await this.#runtimeSession.compact(customInstructions);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (
        this.outOfBandCompactionEmit === emit &&
        this.outOfBandCompactionStarted &&
        !this.outOfBandCompactionCompleted
      ) {
        this.#emitCompactionTimeline({
          turnId: undefined,
          item: {
            type: "compaction",
            status: "completed",
            trigger: "manual",
          },
        });
      }
      emit({
        type: "timeline",
        provider: this.provider,
        item: {
          type: "assistant_message",
          text: `[Error] Failed to compact context: ${message}`,
        },
      });
    } finally {
      if (this.outOfBandCompactionEmit === emit && !this.outOfBandCompactionStarted) {
        this.outOfBandCompactionEmit = null;
        this.outOfBandCompactionStarted = false;
        this.outOfBandCompactionCompleted = false;
      }
    }
  }

  async #executeAutoCompactCommand(
    mode: string | undefined,
    emit: (event: AgentStreamEvent) => void,
  ): Promise<void> {
    let enabled = parseAutoCompactMode(mode);
    if (enabled === "unknown") {
      emit({
        type: "timeline",
        provider: this.provider,
        item: {
          type: "assistant_message",
          text: "[Error] Usage: /autocompact [on|off|toggle]",
        },
      });
      return;
    }
    if (enabled === "toggle") {
      const state = await this.#runtimeSession.getState();
      if (typeof state.autoCompactionEnabled !== "boolean") {
        emit({
          type: "timeline",
          provider: this.provider,
          item: {
            type: "assistant_message",
            text: "[Error] Auto-compaction state is unavailable. Use /autocompact on or /autocompact off.",
          },
        });
        return;
      }
      enabled = !state.autoCompactionEnabled;
    }

    try {
      await this.#runtimeSession.setAutoCompaction(enabled);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      emit({
        type: "timeline",
        provider: this.provider,
        item: {
          type: "assistant_message",
          text: `[Error] Failed to set auto-compaction: ${message}`,
        },
      });
      return;
    }
    this.state = {
      ...this.state,
      autoCompactionEnabled: enabled,
    };
    emit({
      type: "timeline",
      provider: this.provider,
      item: {
        type: "assistant_message",
        text: `Auto-compaction ${enabled ? "enabled" : "disabled"}.`,
      },
    });
  }

  async #requestEntryCapture(reason: string): Promise<void> {
    const requestId = randomUUID();
    const resultPromise = this.#waitForExtensionResult(requestId);
    const payload = Buffer.from(JSON.stringify({ requestId, reason })).toString("base64url");
    await this.#runtimeSession.prompt(`/${OPENKALS_PI_CAPTURE_EXTENSION_COMMAND} ${payload}`);
    await resultPromise;
  }

  #waitForExtensionResult(requestId: string): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingExtensionResults.delete(requestId);
        reject(new Error(`Pi extension result timed out for request ${requestId}`));
      }, this.extensionTimeoutMs);
      this.pendingExtensionResults.set(requestId, { resolve, reject, timer });
    });
  }

  #resolveExtensionResult(requestId: string, result: unknown): void {
    const pending = this.pendingExtensionResults.get(requestId);
    if (!pending) {
      return;
    }
    clearTimeout(pending.timer);
    this.pendingExtensionResults.delete(requestId);
    pending.resolve(result);
  }

  #rejectExtensionResult(requestId: string, error: Error): void {
    const pending = this.pendingExtensionResults.get(requestId);
    if (!pending) {
      return;
    }
    clearTimeout(pending.timer);
    this.pendingExtensionResults.delete(requestId);
    pending.reject(error);
  }

  #rejectAllExtensionResults(error: Error): void {
    for (const requestId of this.pendingExtensionResults.keys()) {
      this.#rejectExtensionResult(requestId, error);
    }
  }

  #recordCapturedUserEntries(entries: PiCapturedEntry[]): void {
    this.capturedUserEntries.splice(0, this.capturedUserEntries.length, ...entries);
    this.capturedUserEntriesById.clear();
    for (const entry of entries) {
      this.capturedUserEntriesById.set(entry.id, entry);
    }
  }

  #handleSubmittedUserEntryMarker(message: string): boolean {
    const payload = parseExtensionMarkerPayload(message, OPENKALS_PI_SUBMITTED_USER_ENTRY_MARKER);
    if (!payload) {
      return false;
    }
    const [entry] = parseCapturedEntries([payload.entry]);
    if (!entry) {
      return true;
    }
    this.#emit({
      type: "timeline",
      provider: this.provider,
      turnId: this.#currentTurnIdForEvent(),
      item: {
        type: "user_message",
        text: entry.text,
        messageId: entry.id,
        ...(this.activeClientMessageId ? { clientMessageId: this.activeClientMessageId } : {}),
      },
    });
    return true;
  }

  #handleEntryCaptureMarker(message: string): boolean {
    const payload = parseExtensionMarkerPayload(message, OPENKALS_PI_ENTRY_CAPTURE_MARKER);
    if (!payload) {
      return false;
    }
    const entries = parseCapturedEntries(payload.entries);
    this.#recordCapturedUserEntries(entries);
    if (typeof payload.requestId === "string") {
      this.#resolveExtensionResult(payload.requestId, entries);
    }
    return true;
  }

  #handleCommandResultMarker(message: string): boolean {
    const payload = parseExtensionMarkerPayload(message, OPENKALS_PI_COMMAND_RESULT_MARKER);
    if (!payload) {
      return false;
    }
    if (typeof payload.requestId !== "string") {
      return true;
    }
    if (payload.ok === true) {
      this.#resolveExtensionResult(payload.requestId, payload.result);
      return true;
    }
    const error = typeof payload.error === "string" ? payload.error : "Pi extension command failed";
    this.#rejectExtensionResult(payload.requestId, new Error(error));
    return true;
  }

  #handleExtensionUiRequest(
    event: Extract<PiRuntimeEvent, { type: "extension_ui_request" }>,
  ): void {
    const message = optionalString(event.message);
    if (event.method === "notify" && message) {
      if (
        this.#handleSubmittedUserEntryMarker(message) ||
        this.#handleEntryCaptureMarker(message) ||
        this.#handleCommandResultMarker(message)
      ) {
        return;
      }
      this.#bufferNoTurnOutput(message);
    }

    if (this.#respondToCombinedAskUserFollowUp(event)) {
      return;
    }

    const shouldCombineOptionalComment =
      event.method === "select" &&
      this.activeAskUserDialog?.allowComment === true &&
      this.activeAskUserDialog.allowMultiple === false;
    const request = mapExtensionUiRequestToPermission(event, {
      provider: this.provider,
      label: "Pi",
      combineOptionalComment: shouldCombineOptionalComment,
      allowFreeform: this.activeAskUserDialog?.allowFreeform,
    });
    if (!request) {
      return;
    }

    this.pendingExtensionUiRequests.set(request.id, request);
    this.#emit({
      type: "permission_requested",
      provider: this.provider,
      request,
      turnId: this.#currentTurnIdForEvent(),
    });
  }

  #respondToCombinedAskUserFollowUp(
    event: Extract<PiRuntimeEvent, { type: "extension_ui_request" }>,
  ): boolean {
    const pending = this.pendingCombinedAskUserResponse;
    if (!pending || event.method !== "input") {
      return false;
    }

    const placeholder = optionalString(event.placeholder);
    if (pending.freeform !== null && !isOptionalInputPlaceholder(placeholder)) {
      this.pendingCombinedAskUserResponse = {
        ...pending,
        freeform: null,
      };
      this.#runtimeSession.respondToExtensionUiRequest(event.id, { value: pending.freeform });
      return true;
    }

    if (isOptionalInputPlaceholder(placeholder)) {
      this.pendingCombinedAskUserResponse = null;
      this.#runtimeSession.respondToExtensionUiRequest(event.id, { value: pending.comment });
      return true;
    }

    return false;
  }

  #handleCommandOutput(textValue: unknown): void {
    if (!this.activeTurnId) {
      return;
    }
    const text = stripAnsi(optionalString(textValue) ?? "").trim();
    if (!text) {
      return;
    }
    if (!this.activeTurnStarted) {
      this.#bufferNoTurnOutput(text);
      return;
    }
    this.#emit({
      type: "timeline",
      provider: this.provider,
      turnId: this.#currentTurnIdForEvent(),
      item: { type: "assistant_message", text },
    });
  }

  #handleRuntimeEvent(event: PiRuntimeEvent): void {
    if (this.closed || this.runtimeCleanupUnconfirmed) return;
    if (isExtensionUiRequestEvent(event)) {
      this.#handleExtensionUiRequest(event);
      return;
    }
    if (isProcessExitEvent(event)) {
      this.#handleProcessExit(event.error);
      return;
    }
    if (event.type === "command_output") {
      this.#handleCommandOutput(event.text);
      return;
    }
    if (event.type === "prompt_result") {
      const requestId = optionalString("id" in event ? event.id : undefined);
      const agentInvoked =
        "agentInvoked" in event && typeof event.agentInvoked === "boolean"
          ? event.agentInvoked
          : undefined;
      if (requestId && agentInvoked !== undefined) {
        if (
          requestId === this.activePromptRequestId &&
          agentInvoked === false &&
          this.activeTurnId
        ) {
          void this.#completeNoTurnPrompt(this.activeTurnId);
        } else if (this.activePromptRequestId === null) {
          this.pendingPromptResults.set(requestId, agentInvoked);
        }
      }
      return;
    }
    if (isPiAgentSessionEvent(event)) {
      this.#handleSessionEvent(event);
      return;
    }
  }

  #handleProcessExit(error: string): void {
    // Pi can run shell tools, extensions and MCP workers outside its owner.
    // Owner exit cannot release their workspace or authorize another writer.
    this.runtimeCleanupUnconfirmed = true;
    const failure = `${piUnconfirmedCleanupMessage(this.#factorySessionToken !== undefined)} ${error}`;
    this.#rejectAllExtensionResults(new Error(failure));
    const turnId = this.activeTurnId ?? undefined;
    this.usagePoller.close();
    this.activeTurnId = null;
    this.activeClientMessageId = null;
    this.activeTurnStarted = false;
    this.#clearNoTurnBuffers();
    this.#emit({
      type: "turn_failed",
      provider: this.provider,
      turnId,
      error: failure,
    });
  }

  #handleSessionEvent(event: PiAgentSessionEvent): void {
    const turnId = this.#currentTurnIdForEvent();

    switch (event.type) {
      case "agent_start":
        this.activeTurnStarted = true;
        this.#clearNoTurnBuffers();
        this.#emit({
          type: "thread_started",
          provider: this.provider,
          sessionId: this.state.sessionId,
        });
        return;
      case "turn_start":
        this.activeTurnStarted = true;
        this.#clearNoTurnBuffers();
        this.#emit({
          type: "turn_started",
          provider: this.provider,
          turnId,
        });
        return;
      case "message_start":
        this.#handleMessageStart(event);
        return;
      case "message_end":
        this.#handleMessageEnd(event, turnId);
        return;
      case "message_update":
        this.#handleMessageUpdate(event, turnId);
        return;
      case "tool_execution_start": {
        const toolCall = parseToolArgs(event.toolName, event.args);
        this.activeToolCalls.set(event.toolCallId, toolCall);
        this.activeAskUserDialog = readActiveAskUserDialog(event.toolName, event.args);
        this.#emitToolCallEvent(event.toolCallId, toolCall, "running", null, null);
        return;
      }
      case "tool_execution_update": {
        const toolCall = this.activeToolCalls.get(event.toolCallId);
        if (!toolCall) {
          return;
        }

        const partialResult = parseToolResult(event.partialResult);
        this.#emitToolCallEvent(event.toolCallId, toolCall, "running", partialResult, null);
        return;
      }
      case "tool_execution_end": {
        this.#handleToolExecutionEnd(event);
        return;
      }
      case "compaction_start":
        this.#emitCompactionTimeline({
          turnId,
          item: {
            type: "compaction",
            status: "loading",
            trigger: event.reason === "manual" ? "manual" : "auto",
          },
        });
        return;
      case "compaction_end":
        this.#emitCompactionTimeline({
          turnId,
          item: {
            type: "compaction",
            status: "completed",
            trigger: event.reason === "manual" ? "manual" : "auto",
          },
        });
        return;
      case "agent_end":
        this.#completeTurn(turnId, event.messages ?? []);
        return;
      default:
        return;
    }
  }

  #handleToolExecutionEnd(
    event: Extract<PiAgentSessionEvent, { type: "tool_execution_end" }>,
  ): void {
    const toolCall =
      this.activeToolCalls.get(event.toolCallId) ?? parseToolArgs(event.toolName, null);
    this.activeToolCalls.delete(event.toolCallId);

    if (event.toolName === "ask_user") {
      this.activeAskUserDialog = null;
      this.pendingCombinedAskUserResponse = null;
    }

    const result = parseToolResult(event.result);
    const error = event.isError ? event.result : null;
    const status = event.isError ? "failed" : "completed";
    this.#emitToolCallEvent(event.toolCallId, toolCall, status, result, error);
  }

  #emitCompactionTimeline(input: {
    turnId: string | undefined;
    item: Extract<AgentStreamEvent, { type: "timeline" }>["item"];
  }): void {
    const emitOutOfBand = this.outOfBandCompactionEmit;
    if (emitOutOfBand && input.item.type === "compaction") {
      if (input.item.status === "loading") {
        this.outOfBandCompactionStarted = true;
      }
      if (input.item.status === "completed") {
        this.outOfBandCompactionCompleted = true;
      }
    }
    const event: AgentStreamEvent = {
      type: "timeline",
      provider: this.provider,
      ...(emitOutOfBand ? {} : { turnId: input.turnId }),
      item: input.item,
    };
    if (emitOutOfBand) {
      emitOutOfBand(event);
      if (input.item.type === "compaction" && input.item.status === "completed") {
        this.outOfBandCompactionEmit = null;
        this.outOfBandCompactionStarted = false;
        this.outOfBandCompactionCompleted = false;
      }
      return;
    }
    this.#emit(event);
  }

  #handleMessageUpdate(
    event: Extract<PiAgentSessionEvent, { type: "message_update" }>,
    turnId: string | undefined,
  ): void {
    if (event.message && event.message.role !== "assistant") {
      return;
    }
    if (event.assistantMessageEvent.type === "text_delta") {
      // Pi-compatible runtimes may emit updates without a preceding message_start.
      this.activeAssistantMessageId ??= event.message?.responseId || randomUUID();
      this.#emit({
        type: "timeline",
        provider: this.provider,
        turnId,
        item: {
          type: "assistant_message",
          text: event.assistantMessageEvent.delta ?? "",
          messageId: this.activeAssistantMessageId,
        },
      });
      return;
    }
    if (event.assistantMessageEvent.type === "thinking_delta") {
      this.#emit({
        type: "timeline",
        provider: this.provider,
        turnId,
        item: {
          type: "reasoning",
          text: event.assistantMessageEvent.delta ?? "",
        },
      });
    }
  }

  #handleMessageStart(event: Extract<PiAgentSessionEvent, { type: "message_start" }>): void {
    if (event.message.role === "assistant") {
      this.activeAssistantMessageId = event.message.responseId || null;
    }
  }

  #handleMessageEnd(
    event: Extract<PiAgentSessionEvent, { type: "message_end" }>,
    turnId: string | undefined,
  ): void {
    if (event.message.role === "assistant") {
      this.activeAssistantMessageId = null;
      return;
    }
    if (event.message.role === "custom") {
      // The Pi extension injects this as hidden user-level goal data. It is
      // neither an assistant answer nor a terminal event for the active turn.
      if (
        this.#config.providerOptions?.factorySessionGoal !== undefined &&
        event.message.customType === "openkals-factory-goal-context.v1" &&
        event.message.display === false
      )
        return;
      const text = getUserMessageText(event.message.content);
      if (text) {
        this.#emit({
          type: "timeline",
          provider: this.provider,
          turnId,
          item: { type: "assistant_message", text },
        });
      }
      this.#completeTurn(turnId, []);
      return;
    }
  }

  #emitToolCallEvent(
    toolCallId: string,
    toolCall: PiTrackedToolCall,
    status: "running" | "completed" | "failed",
    result: PiToolResult,
    error: unknown,
  ): boolean {
    const turnId = this.#currentTurnIdForEvent();
    const detail = this.#mapToolDetail(toolCallId, toolCall, result);
    if (!detail) {
      return false;
    }
    const baseItem = {
      type: "tool_call" as const,
      callId: toolCallId,
      name: resolveToolCallName(toolCall, result),
      detail,
    };
    const item =
      status === "failed" ? { ...baseItem, status, error } : { ...baseItem, status, error: null };
    this.#emit({
      type: "timeline",
      provider: this.provider,
      turnId,
      item,
    });
    return true;
  }

  #mapToolDetail(
    _toolCallId: string,
    toolCall: PiTrackedToolCall,
    result: PiToolResult,
  ): ToolCallDetail | null {
    return mapToolDetail(toolCall, result);
  }

  #completeTurn(turnId: string | undefined, messages: PiAgentMessage[]): void {
    if (turnId && this.interruptingTurnId === turnId && isPiAbortedTerminalResponse(messages)) {
      this.interruptedTerminalError = {
        turnId,
        error: latestPiErrorMessage(messages) ?? "Pi turn failed",
      };
      return;
    }
    if (
      isPiAbortedTerminalResponse(messages) &&
      (turnId === this.lastInterruptedTurnId || (!turnId && this.lastInterruptedTurnId !== null))
    ) {
      this.lastInterruptedTurnId = null;
      return;
    }
    this.activeTurnId = null;
    this.activeClientMessageId = null;
    this.activeAssistantMessageId = null;
    this.activeTurnStarted = false;
    this.#clearNoTurnBuffers();
    const errorMessage = latestPiErrorMessage(messages);
    if (typeof errorMessage === "string" && errorMessage.length > 0) {
      this.usagePoller.stopTurn();
      this.#emit({
        type: "turn_failed",
        provider: this.provider,
        turnId,
        error: errorMessage,
      });
      return;
    }
    const finalUsage = this.usagePoller.completeTurn(turnId);
    this.#emit({
      type: "turn_completed",
      provider: this.provider,
      turnId,
    });
    void this.#refreshAfterTurn(finalUsage);
  }

  async #refreshState(): Promise<void> {
    this.state = await this.#runtimeSession.getState();
  }

  async #refreshAfterTurn(finalUsage: Promise<void>): Promise<void> {
    await Promise.all([this.#refreshState().catch(() => undefined), finalUsage]);
  }
}

function assertFactoryReservationState(
  state: PiSessionState,
  reservation: { sessionId: string; sessionDir: string },
  sessionFile?: string,
): void {
  if (
    state.sessionId !== reservation.sessionId ||
    !state.sessionFile ||
    dirname(resolvePath(state.sessionFile)) !== reservation.sessionDir ||
    (sessionFile && resolvePath(state.sessionFile) !== resolvePath(sessionFile))
  )
    throw new Error("Factory Pi session did not match its durable reservation.");
}

export class PiRpcAgentClient implements AgentClient {
  readonly provider: AgentProvider;
  readonly capabilities: AgentCapabilityFlags;

  private readonly logger: Logger;
  private readonly runtimeSettings?: ProviderRuntimeSettings;
  private readonly providerParams: PiProviderParams;
  private readonly runtime: PiRuntime;
  private readonly usagePollScheduler?: PiUsagePollScheduler;

  constructor(options: PiRpcAgentClientOptions) {
    this.provider = PI_PROVIDER;
    this.capabilities = capabilitiesForClient();
    this.logger = options.logger;
    this.runtimeSettings = options.runtimeSettings;
    this.providerParams = PiProviderParamsSchema.parse(options.providerParams ?? {});
    this.runtime = options.runtime ?? createRuntime(options.logger, options.runtimeSettings);
    this.usagePollScheduler = options.usagePollScheduler;
  }

  async supportsNativeIntegrationPolicy(config: AgentSessionConfig): Promise<boolean> {
    return (
      !Object.keys(config.mcpServers ?? {}).length &&
      (await this.runtime.supportsFactoryGoalTaskMessages())
    );
  }

  async supportsFactorySessionGoals(): Promise<boolean> {
    return this.runtime.supportsFactoryGoalTaskMessages();
  }

  resolveConfiguredModel(model: AgentModelDefinition): AgentModelDefinition {
    const reference = parseModelReference(model.id);
    if (!reference?.provider || model.id !== `${reference.provider}/${reference.id}`) return model;
    // A curated list skips discovery. Pi still routes this exact vendor/model
    // through its native provider argument; aliases cannot establish a vendor.
    return {
      ...model,
      metadata: {
        ...model.metadata,
        provider: reference.provider,
        modelId: reference.id,
        factoryManagedGoalContext: true,
      },
    };
  }

  async createSession(
    config: AgentSessionConfig,
    launchContext?: AgentLaunchContext,
  ): Promise<AgentSession> {
    if (config.providerOptions?.factorySessionGoal !== undefined) {
      const goal = parsePiFactorySessionGoal(config.providerOptions.factorySessionGoal);
      return this.startFactoryGoalSession(config, goal, launchContext);
    }
    const goalLaunchOptions = piFactoryGoalLaunchOptions(config);
    const mcpEnv = {
      ...this.runtimeSettings?.env,
      ...launchContext?.env,
    };
    const mcpConfig = await this.prepareMcpConfig(config.cwd, config.mcpServers, mcpEnv);
    const openkalsExtension = createPiopenKalsExtensionFile(
      composeSystemPromptParts(config.systemPrompt, config.daemonAppendSystemPrompt),
    );
    let runtimeSession: PiRuntimeSession;
    try {
      runtimeSession = await this.runtime.startSession({
        cwd: config.cwd,
        model: config.model,
        thinkingOptionId:
          normalizePiThinkingOption(config.thinkingOptionId) ?? DEFAULT_PI_THINKING_LEVEL,
        noSession: config.internal === true,
        env: launchContext?.env,
        mcpConfigPath: mcpConfig?.path,
        extensionPaths: openkalsExtension ? [openkalsExtension.path] : undefined,
        ...goalLaunchOptions,
      });
    } catch (error) {
      mcpConfig?.cleanup();
      openkalsExtension?.cleanup();
      throw error;
    }
    try {
      return new PiRpcAgentSession({
        runtimeSession,
        config,
        initialState: await runtimeSession.getState(),
        capabilities: capabilitiesForSession(mcpConfig !== null),
        cleanup: combineCleanup([mcpConfig?.cleanup, openkalsExtension?.cleanup]),
        extensionTimeoutMs: this.providerParams.extensionTimeoutMs,
        logger: this.logger,
        usagePollScheduler: this.usagePollScheduler,
      });
    } catch (error) {
      await runtimeSession.close().catch(() => undefined);
      mcpConfig?.cleanup();
      openkalsExtension?.cleanup();
      throw error;
    }
  }

  async resumeSession(
    handle: AgentPersistenceHandle,
    overrides?: Partial<AgentSessionConfig>,
    launchContext?: AgentLaunchContext,
  ): Promise<AgentSession> {
    if (handle.metadata?.runtimeCleanupUnconfirmed === true)
      throw new Error(
        piUnconfirmedCleanupMessage(handle.metadata.factorySessionGoal !== undefined),
      );
    const sessionFile = handle.nativeHandle;
    if (!sessionFile) {
      throw new Error("Pi resume requires a native session file handle");
    }

    const persistenceMetadata = parsePersistenceMetadata(handle.metadata);
    const resumeConfig = buildResumeConfig(persistenceMetadata, overrides, this.provider);
    if (persistenceMetadata.factorySessionGoal) {
      return this.startFactoryGoalSession(
        resumeConfig.config,
        persistenceMetadata.factorySessionGoal,
        launchContext,
        sessionFile,
      );
    }
    await assertUnmanagedPiSessionFile(sessionFile);
    piFactoryGoalLaunchOptions(resumeConfig.config);

    const mcpEnv = {
      ...this.runtimeSettings?.env,
      ...launchContext?.env,
    };
    const mcpConfig = await this.prepareMcpConfig(
      resumeConfig.cwd,
      resumeConfig.config.mcpServers,
      mcpEnv,
    );
    const openkalsExtension = createPiopenKalsExtensionFile(
      composeSystemPromptParts(
        resumeConfig.config.systemPrompt,
        resumeConfig.config.daemonAppendSystemPrompt,
      ),
    );
    let runtimeSession: PiRuntimeSession;
    try {
      runtimeSession = await this.runtime.startSession(
        buildResumeStartInput({
          resumeConfig,
          sessionFile,
          launchContext,
          mcpConfig,
          openkalsExtension,
        }),
      );
    } catch (error) {
      mcpConfig?.cleanup();
      openkalsExtension?.cleanup();
      throw error;
    }
    try {
      return new PiRpcAgentSession({
        runtimeSession,
        config: resumeConfig.config,
        initialState: await runtimeSession.getState(),
        capabilities: capabilitiesForSession(mcpConfig !== null),
        cleanup: combineCleanup([mcpConfig?.cleanup, openkalsExtension?.cleanup]),
        extensionTimeoutMs: this.providerParams.extensionTimeoutMs,
        logger: this.logger,
        usagePollScheduler: this.usagePollScheduler,
      });
    } catch (error) {
      await runtimeSession.close().catch(() => undefined);
      mcpConfig?.cleanup();
      openkalsExtension?.cleanup();
      throw error;
    }
  }

  private async startFactoryGoalSession(
    config: AgentSessionConfig,
    goal: PiFactorySessionGoal,
    launchContext?: AgentLaunchContext,
    sessionFile?: string,
  ): Promise<AgentSession> {
    if (!launchContext?.factorySessionToken)
      throw new Error("Factory Pi sessions require a manager-owned control capability.");
    const reservation = launchContext.factorySessionReservation;
    if (!reservation) throw new Error("Factory Pi sessions require a durable session reservation.");
    if (sessionFile && dirname(resolvePath(sessionFile)) !== reservation.sessionDir)
      throw new Error("Factory Pi session path does not match its reservation.");
    const launchOptions = piFactoryGoalLaunchOptions(config);
    if (!(await this.runtime.supportsFactoryGoalTaskMessages())) {
      throw new Error(
        "Factory Pi goals require a verified compatible Pi executable. Install a supported Pi version and retry.",
      );
    }
    const integration = createPiopenKalsExtensionFile(
      composeSystemPromptParts(undefined, config.daemonAppendSystemPrompt),
    );
    const secret = randomBytes(32).toString("base64url");
    let goalExtension: PiTempFile;
    try {
      goalExtension = createPiFactoryGoalExtensionFile(goal, secret);
    } catch (error) {
      integration.cleanup();
      throw error;
    }
    const cleanup = combineCleanup([integration.cleanup, goalExtension.cleanup]);
    let runtimeSession: PiRuntimeSession;
    try {
      runtimeSession = await this.runtime.startSession({
        cwd: config.cwd,
        model: config.model,
        thinkingOptionId:
          normalizePiThinkingOption(config.thinkingOptionId) ?? DEFAULT_PI_THINKING_LEVEL,
        env: launchContext?.env,
        sessionDir: reservation.sessionDir,
        ...(sessionFile ? { session: sessionFile } : { sessionId: reservation.sessionId }),
        extensionPaths: [integration.path, goalExtension.path],
        factoryCreationAdmission: launchContext.factoryCreationAdmission,
        ...launchOptions,
      });
    } catch (error) {
      if (error instanceof PiFactoryGoalPreSpawnError) {
        cleanup?.();
        throw error;
      }
      throwUnconfirmedFactoryGoalCleanup();
    }
    let session: PiRpcAgentSession | undefined;
    try {
      const initialState = await runtimeSession.getState();
      assertFactoryReservationState(initialState, reservation, sessionFile);
      session = new PiRpcAgentSession({
        runtimeSession,
        config,
        initialState,
        capabilities: capabilitiesForSession(false),
        cleanup,
        factoryGoalExtensionPath: goalExtension.path,
        factoryGoalSecret: secret,
        factorySessionToken: launchContext.factorySessionToken,
        extensionTimeoutMs: this.providerParams.extensionTimeoutMs,
        logger: this.logger,
        usagePollScheduler: this.usagePollScheduler,
      });
      await session.verifyFactorySessionGoal(!sessionFile, !sessionFile);
      launchContext.factoryCreationAdmission?.();
      return session;
    } catch {
      if (session) return await session.failFactoryGoalSetup(launchContext.factorySessionToken);
      return await failPiFactoryGoalSetup(runtimeSession);
    }
  }

  async fetchCatalog(
    options: FetchCatalogOptions,
    context?: ProviderRefreshContext,
  ): Promise<ProviderCatalog> {
    let runtimeSession: PiRuntimeSession | undefined;
    let closePromise: Promise<void> | undefined;
    const closeSession = () => {
      if (!runtimeSession) return Promise.resolve();
      closePromise ??= runtimeSession.close();
      return closePromise;
    };
    const handleAbort = () => void closeSession().catch(() => undefined);
    context?.signal.addEventListener("abort", handleAbort, { once: true });
    try {
      await runProviderRefreshActivity(context, "runtime.start", async () => {
        runtimeSession = await this.runtime.startSession({
          cwd: options.scope === "global" ? homedir() : options.cwd,
          signal: context?.signal,
        });
        if (context?.signal.aborted) await closeSession();
      });
      if (!runtimeSession) throw new Error("Pi catalog runtime did not start");
      const catalogSession = runtimeSession;
      const models = transformPiModels(
        (
          await runProviderRefreshActivity(context, "get_available_models", () =>
            catalogSession.getAvailableModels(null),
          )
        ).map((model) => mapPiModel(model, PI_PROVIDER)),
      );
      return { models, modes: [], credentialedModelIds: models.map((model) => model.id) };
    } finally {
      context?.signal.removeEventListener("abort", handleAbort);
      await closeSession();
    }
  }

  async listFeatures(_config: AgentSessionConfig): Promise<AgentFeature[]> {
    return [];
  }

  async listImportableSessions(
    options?: ListImportableSessionsOptions,
  ): Promise<ImportableProviderSession[]> {
    return await listPiImportableSessions({
      ...options,
      sessionDir: this.providerParams.sessionDir,
      runtimeSettings: this.runtimeSettings,
    });
  }

  async importSession(input: ImportProviderSessionInput, context: ImportProviderSessionContext) {
    const importConfig = await readPiImportSessionConfig(input.providerHandleId);
    return importSessionFromPersistence({
      provider: this.provider,
      request: input,
      context,
      resumeSession: this.resumeSession.bind(this),
      config: importConfig,
    });
  }

  async isAvailable(): Promise<boolean> {
    try {
      const launch = await this.resolvePiLaunch();
      const availability = await checkProviderLaunchAvailable(launch);
      return availability.available;
    } catch {
      return false;
    }
  }

  async getDiagnostic(): Promise<{ diagnostic: string }> {
    try {
      const launch = await this.resolvePiLaunch();
      const availability = await checkProviderLaunchAvailable(launch);
      const authConfigPath = join(homedir(), ".pi", "agent", "auth.json");

      return {
        diagnostic: formatProviderDiagnostic("Pi", [
          ...(await buildCommandResolutionDiagnosticRows(launch, {
            knownBinaryNames: [launch.command],
          })),
          ...(await buildBinaryDiagnosticRows(launch, availability)),
          {
            label: "Auth config (~/.pi/agent/auth.json)",
            value: existsSync(authConfigPath) ? "found" : "not found",
          },
        ]),
      };
    } catch (error) {
      this.logger.debug({ err: error }, "Pi diagnostic lookup failed");
      return {
        diagnostic: formatProviderDiagnosticError("Pi", error),
      };
    }
  }

  private async prepareMcpConfig(
    cwd: string,
    servers: Record<string, McpServerConfig> | undefined,
    env: Record<string, string> | undefined,
  ): Promise<PiMcpConfigFile | null> {
    if (!servers || Object.keys(servers).length === 0) {
      return null;
    }
    if (!(await this.detectMcpAdapter(cwd, env))) {
      return null;
    }
    return createPiMcpConfigFile(servers, { piGlobalConfigEnv: env });
  }

  private async detectMcpAdapter(cwd: string, env?: Record<string, string>): Promise<boolean> {
    const runtimeSession = await this.runtime.startSession({ cwd, env }).catch((error) => {
      this.logger.debug({ err: error, cwd }, "Pi MCP adapter probe failed to start");
      return null;
    });
    if (!runtimeSession) {
      return false;
    }
    try {
      return (await runtimeSession.getCommands()).some(isPiMcpAdapterCommand);
    } catch (error) {
      this.logger.debug({ err: error, cwd }, "Pi MCP adapter probe failed");
      return false;
    } finally {
      await runtimeSession.close().catch(() => undefined);
    }
  }

  private async resolvePiLaunch(): Promise<ResolvedProviderLaunch> {
    return resolveProviderLaunch({
      commandConfig: this.runtimeSettings?.command,
      defaultBinary: PI_BINARY_COMMAND,
    });
  }
}
