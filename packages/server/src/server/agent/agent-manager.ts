import type { RecoveryGoalSettlementClaim } from "./recovery-goal-settlement.js";
import { recoveryResultCandidate } from "./recovery-result-reconciliation.js";
import { collectRecoveryTurnResult } from "./recovery-turn-collector.js";
import { captureRecoveryHandoffReceipt } from "./recovery-handoff-evidence.js";
import { requiresExplicitNativeIntegrations } from "./native-integration-policy.js";
import { createHash, randomUUID } from "node:crypto";
import type { AgentMessageAuthor } from "@openkals/protocol/multiplayer/message-author";
import { dirname, resolve } from "node:path";
import { stat } from "node:fs/promises";
import {
  AGENT_LIFECYCLE_STATUSES,
  type AgentLifecycleStatus,
} from "@openkals/protocol/agent-lifecycle";
import {
  getParentAgentIdFromLabels,
  hasOpenAgentTab,
  isDelegatedAgent,
  isOpenAgentTabLabel,
  PARENT_AGENT_ID_LABEL,
} from "@openkals/protocol/agent-labels";
import type { Logger } from "pino";
import type { ProviderOptions, ToolPolicy } from "@openkals/protocol/agent-types";
import { FactoryGoalTurnWaitSchema } from "@openkals/protocol/messages";
import { z } from "zod";
import type { TerminalManager } from "../../terminal/terminal-manager.js";
import type {
  FactoryWorkAuthority,
  FactoryWorkAuthorityVerifier,
} from "./factory-work-authority.js";
import { FactoryPiReservations, type FactoryPiReservation } from "./factory-pi-reservations.js";
import { FactoryPiTurnResults } from "./factory-pi-turn-results.js";
import {
  planNativeGoalRecovery,
  settleNativeGoalRecovery,
  NativeGoalRecoveryPlanSchema,
  type NativeGoalRecoveryPlan,
} from "./native-goal-recovery.js";
import {
  FACTORY_TURN_MAX_BYTES,
  FACTORY_SESSION_RECEIPT_MAX_BYTES,
  type FactoryTurnReceipt,
} from "./factory-turn-receipt.js";
import { PiFactorySessionGoalSchema } from "./providers/pi/options.js";
import {
  readClosedFactoryPiSession,
  uncertainFactoryPiRecovery,
  withFactoryPiIdleCloseReceipt,
} from "./factory-pi-recovery.js";

interface FactoryTurnEvidence {
  fingerprint: string;
  promptDigest: string;
  turnId: string | null;
  receipt?: Promise<FactoryTurnReceipt | null>;
  resultBytes?: number;
}

import {
  getAgentStreamEventTurnId,
  type AgentCapabilityFlags,
  type AgentClient,
  type AgentCreateSessionOptions,
  type AgentResumeSessionOptions,
  type AgentFeature,
  type FactorySessionGoalState,
  type FactorySessionGoalTransition,
  type FactoryRecoveryStopInput,
  type AgentRecoveryGoalObservation,
  type AgentLaunchContext,
  type AgentSlashCommand,
  type AgentMode,
  type AgentPermissionRequest,
  type AgentPermissionResponse,
  type AgentPermissionResult,
  type AgentPersistenceHandle,
  type AgentProviderNotice,
  type AgentPromptInput,
  type AgentProvider,
  type AgentRunOptions,
  type AgentSteerOptions,
  type AgentRunResult,
  type AgentSession,
  type AgentSessionConfig,
  type SteerResult,
  type AgentStreamEvent,
  type AgentTimelineItem,
  type AgentUsage,
  type AgentRuntimeInfo,
  type ImportedTimelineEntry,
  type ImportableProviderSession,
  type ListImportableSessionsOptions,
} from "./agent-sdk-types.js";
import { buildArchivedAgentRecord, type ArchivedStoredAgentRecord } from "./agent-archive.js";
import type { StoredAgentRecord, AgentStorage } from "./agent-storage.js";
import type { AgentOwner } from "./agent-owner.js";
import {
  InMemoryAgentTimelineStore,
  type SeedAgentTimelineOptions,
} from "./agent-timeline-store.js";
import {
  projectCodexMachineResult,
  projectLastLogicalAssistantSegment,
  stitchLastLogicalAssistantSegments,
  type LastLogicalAssistantSegment,
} from "./assistant-message-projection.js";
import type {
  AgentTimelineFetchOptions,
  AgentTimelineCompleteCommittedView,
  AgentTimelineFetchResult,
  AgentTimelineRow,
  AgentTimelineStore,
} from "./agent-timeline-store-types.js";
import { DurableTimelineBuffer, type DurableTimelineTimers } from "./durable-timeline-buffer.js";
import { reconcileProviderHistory } from "./history-reconciliation.js";
import {
  AGENT_STREAM_COALESCE_DEFAULT_WINDOW_MS,
  AgentStreamCoalescer,
} from "./agent-stream-coalescer.js";
import { limitAgentTimelineItemContent } from "./agent-timeline-content.js";
import { AgentRunState, type ForegroundTurnWaiter } from "./agent-run-state.js";
import { invokeRewindCapability, type RewindMode } from "./rewind/rewind.js";
import { isSystemInjectedEnvelope, formatSystemNotificationPrompt } from "./agent-prompt.js";
import type { QuotaReplacementRequest, QuotaReplacementResult } from "./quota-recovery.js";
import type { RecoveryBinding } from "./quota-recovery-policy.js";
import {
  stripInternalopenKalsMcpServer,
  withRuntimeopenKalsMcpServer,
} from "./runtime-mcp-config.js";
import { resolveCreateAgentTitles } from "./create-agent-title.js";
import type { openKalsToolCatalogFactory } from "./tools/types.js";
import {
  ProviderSubagentStore,
  type ProviderSubagentDescriptor,
  type ProviderSubagentStoreEvent,
} from "./provider-subagents/store.js";

const RELOAD_SESSION_CLOSE_TIMEOUT_MS = 3_000;
const INTERRUPT_SESSION_TIMEOUT_MS = 2_000;
const STORED_AGENT_CAPABILITIES: AgentCapabilityFlags = {
  supportsStreaming: false,
  supportsSessionPersistence: true,
  supportsDynamicModes: false,
  supportsMcpServers: false,
  supportsReasoningStream: false,
  supportsToolInvocations: true,
  supportsRewindConversation: false,
  supportsRewindFiles: false,
  supportsRewindBoth: false,
};

type TimeoutResult = "completed" | "timed_out";

function submittedPromptText(prompt: AgentPromptInput): string {
  if (typeof prompt === "string") {
    return prompt;
  }
  return prompt
    .flatMap((block) => (block.type === "text" && !("mimeType" in block) ? [block.text] : []))
    .join("\n")
    .trim();
}

export class AgentManagerShuttingDownError extends Error {
  constructor() {
    super("Agent manager is shutting down");
    this.name = "AgentManagerShuttingDownError";
  }
}

export class AgentRunCancellationError extends Error {
  constructor(agentId: string, action: "reload" | "replace" | "rewind" | "stop") {
    super(
      `Cannot ${action} agent ${agentId} because its active run cancellation was not acknowledged`,
    );
    this.name = "AgentRunCancellationError";
  }
}

export type AgentRunCancellationResult =
  | { status: "not_running" }
  | { status: "settled" }
  | { status: "refused" };

interface PreparedSessionConfig {
  storedConfig: AgentSessionConfig;
  launchConfig: AgentSessionConfig;
}

interface NormalizeConfigOptions {
  resolveDefaultModel?: boolean;
  env?: Record<string, string>;
}

interface TimeoutOptions {
  operation: Promise<void>;
  timeoutMs: number;
  onLateError?: (error: unknown) => void;
}

function formatProviderList(providers: readonly string[]): string {
  return providers.length > 0 ? providers.join(", ") : "none";
}

function buildStoredAgentConfig(record: StoredAgentRecord): AgentSessionConfig {
  const config: AgentSessionConfig = {
    provider: record.provider,
    cwd: record.cwd,
  };
  if (!record.config) {
    return config;
  }
  if (record.config.nativeIntegrationPolicy != null)
    config.nativeIntegrationPolicy = record.config.nativeIntegrationPolicy;
  if (record.config.openkalsTools != null) config.openkalsTools = record.config.openkalsTools;
  if (record.config.modeId != null) config.modeId = record.config.modeId;
  if (record.config.model != null) config.model = record.config.model;
  if (record.config.thinkingOptionId != null) {
    config.thinkingOptionId = record.config.thinkingOptionId;
  }
  if (record.config.featureValues != null) {
    config.featureValues = record.config.featureValues;
  }
  if (record.config.providerOptions != null) {
    config.providerOptions = record.config.providerOptions;
  }
  if (record.config.toolPolicy != null) config.toolPolicy = record.config.toolPolicy;
  if (record.config.systemPrompt != null) {
    config.systemPrompt = record.config.systemPrompt;
  }
  if (record.config.mcpServers != null) config.mcpServers = record.config.mcpServers;
  return stripInternalopenKalsMcpServer(config);
}

export { AGENT_LIFECYCLE_STATUSES, type AgentLifecycleStatus };
export type {
  AgentTimelineCursor,
  AgentTimelineFetchDirection,
  AgentTimelineFetchOptions,
  AgentTimelineFetchResult,
  AgentTimelineRow,
  AgentTimelineWindow,
} from "./agent-timeline-store-types.js";

export type AgentManagerEvent =
  | { type: "agent_state"; agent: ManagedAgent }
  | { type: "provider_subagent"; event: ProviderSubagentStoreEvent }
  | {
      type: "agent_stream";
      agentId: string;
      event: AgentStreamEvent;
      seq?: number;
      epoch?: string;
      timestamp?: string;
    };

export type AgentSubscriber = (event: AgentManagerEvent) => void;

export interface SubscribeOptions {
  agentId?: string;
  replayState?: boolean;
}

interface HydrateTimelineOptions {
  force?: boolean;
  broadcast?: boolean | (() => boolean);
}

export type ImportablePersistedAgentQueryOptions = ListImportableSessionsOptions & {
  /**
   * When set, only providers in this set are scanned, in addition to the
   * built-in importable allowlist + enabled + non-derived rules.
   */
  providerFilter?: Set<string>;
};

export interface ManagedImportableProviderSession extends ImportableProviderSession {
  provider: AgentProvider;
}

export type AgentAttentionCallback = (params: {
  agentId: string;
  provider: AgentProvider;
  reason: "finished" | "error" | "permission";
}) => void;

export type AgentArchivedCallback = (agentId: string) => Promise<void> | void;

export interface ProviderAvailability {
  provider: AgentProvider;
  available: boolean;
  error: string | null;
}

interface AgentManagerRescueTimeouts {
  reloadSessionCloseMs?: number;
  interruptSessionMs?: number;
}

interface ProviderEnabledFlag {
  enabled: boolean;
  derivedFromProviderId?: string | null;
  validateOptions?: (options: ProviderOptions | undefined) => ProviderOptions | undefined;
  applyOptions?: (
    config: AgentSessionConfig,
    options: ProviderOptions | undefined,
  ) => AgentSessionConfig;
  applyToolPolicy?: (
    config: AgentSessionConfig,
    toolPolicy: ToolPolicy | undefined,
  ) => AgentSessionConfig;
}
type ProviderEnabledMap = Partial<Record<AgentProvider, ProviderEnabledFlag>>;
type ProviderClientMap = Partial<Record<AgentProvider, AgentClient>>;

export interface CreateAgentOptions {
  labels?: Record<string, string>;
  initialPrompt?: string;
  env?: Record<string, string>;
  persistSession?: boolean;
  initialTitle?: string | null;
  // undefined is an explicit decision: the agent never appears in the sidebar.
  workspaceId: string | undefined;
  owner?: AgentOwner;
  // Supplied by the daemon after authenticating the creating plugin, never by a client payload.
  factoryGoalOwner?: string;
  factoryWorkAuthority?: FactoryWorkAuthority;
  // COMPAT(createAgentOpenkalsTools): added in v0.5.0-beta.3, remove optional after 2027-02-22.
  openkalsTools?: "all" | "none";
}

export interface AgentManagerOptions {
  factoryWorkAuthorityVerifier?: FactoryWorkAuthorityVerifier;
  factoryPiReservations?: FactoryPiReservations;
  clients?: ProviderClientMap;
  providerDefinitions?: ProviderEnabledMap;
  idFactory?: () => string;
  registry?: AgentStorage;
  onAgentAttention?: AgentAttentionCallback;
  onWorkspaceStateMayHaveChanged?: (params: { cwd: string }) => void;
  durableTimelineStore?: AgentTimelineStore;
  terminalManager?: TerminalManager | null;
  mcpBaseUrl?: string;
  mcpAuthToken?: string;
  openkalsToolsEnabled?: boolean;
  openkalsToolCatalogFactory?: openKalsToolCatalogFactory;
  appendSystemPrompt?: string;
  agentStreamCoalesceWindowMs?: number;
  durableTimelineCoalesceWindowMs?: number;
  durableTimelineTimers?: DurableTimelineTimers;
  rescueTimeouts?: AgentManagerRescueTimeouts;
  beforeSteerUnavailableFallback?: (input: {
    agentId: string;
    expectedTurnId: string;
  }) => Promise<void>;
  logger: Logger;
}

export interface FactorySourceRecoveryBridge {
  prepare(): Promise<FactoryRecoveryStopInput | null>;
  paused(state: FactorySessionGoalState): Promise<void>;
}

export interface AgentSessionHandoffInput {
  agentId: string;
  expectedSession: AgentSession;
  expectedUpdatedAt: number;
  /** Resolved by the run owner, including equivalent permissions and provider-specific restrictions. */
  target: RecoveryBinding &
    Pick<
      AgentSessionConfig,
      | "modeId"
      | "thinkingOptionId"
      | "featureValues"
      | "providerOptions"
      | "nativeIntegrationPolicy"
    >;
  recoveryIdentity?: {
    scopeKey: string;
    taskId: string;
    failureId: string;
    sourceBinding: string;
    sourceRequestId?: string;
  };
  context: string;
  outputSchema?: unknown;
  /** Explicit owner grant; never infer internal-tool access from the replacement provider. */
  openkalsTools: "all" | "none";
  signal: AbortSignal;
  admit: QuotaReplacementRequest["admit"];
  reservation?: object;
  runOwner?: { ownerId: string; pluginId: string; authority: FactoryWorkAuthority };
  /** Daemon-derived Factory generation and reviewer class; never supplied by a UI caller. */
  recoveryLabels?: Record<"openkals.factory.generation" | "openkals.factory.class", string>;
  deadlineAt?: number;
  verifyOwner?(): Promise<boolean>;
  sourceStopped?(handle: AgentPersistenceHandle | null): Promise<void>;
  recoveryGoal?(): import("./native-goal-recovery.js").NativeGoalRecoveryPlan | undefined;
  recoveryGoalObservation?: AgentRecoveryGoalObservation;
  /** Live journal authority, provided only by the daemon's owning-run coordinator. */
  factorySourceRecovery?: FactorySourceRecoveryBridge;
}

export interface AgentRuntimeRetirementInput {
  agentId: string;
  expectedMessageId: string;
  expectedProvider: string;
  expectedModel: string;
}

export type AgentRuntimeRetirementResult =
  | { kind: "retired"; archivedAt: string }
  | { kind: "changed" }
  | { kind: "unconfirmed" };

interface ManagedPiHandoffSource {
  plan: NativeGoalRecoveryPlan;
  observation: Extract<AgentRecoveryGoalObservation, { kind: "recorded" }>;
  control?: FactoryRecoveryStopInput;
}

interface SessionHandoffState {
  source: ActiveManagedAgent;
  canceled: boolean;
  cleanupConfirmed: boolean;
  sourceStoppedAcknowledged: boolean;
  controlRevision?: string;
  turnAdmitted: boolean;
  turnAcknowledged: boolean;
  nativeGoal: boolean;
  managedPiSource: ManagedPiHandoffSource | null;
  replacement?: AgentSession;
  done: Promise<void>;
  reservation?: object;
}

interface QuotaRecoveryReservation {
  token: object;
  session: AgentSession;
  cancel(): void;
}

interface SessionHandoffTurn {
  input: AgentSessionHandoffInput;
  state: SessionHandoffState;
  grant: import("./quota-recovery.js").QuotaRecoveryGrant;
}

interface FailedStartRequest {
  agent: ActiveManagedAgent;
  prompt: AgentPromptInput;
  options?: AgentRunOptions;
}

export type ActiveTurnSteerDispatchResult =
  | { status: "inactive" | "steered" }
  | { status: "replaced"; iterator: AsyncGenerator<AgentStreamEvent> };

function stripSteerOptions(options?: AgentSteerOptions): AgentRunOptions | undefined {
  if (!options) return undefined;
  const { clearPendingPermissions: _, ...runOptions } = options;
  return runOptions;
}

export interface WaitForAgentOptions {
  signal?: AbortSignal;
  waitForActive?: boolean;
}

export interface WaitForAgentResult {
  status: AgentLifecycleStatus;
  permission: AgentPermissionRequest | null;
  lastMessage: string | null;
  canceled?: { turnId: string };
}

export interface WaitForAgentStartOptions {
  signal?: AbortSignal;
}

type AttentionState =
  | { requiresAttention: false }
  | {
      requiresAttention: true;
      attentionReason: "finished" | "error" | "permission";
      attentionTimestamp: Date;
    };

function resolveInitialAttention(input: AttentionState | undefined): AttentionState {
  if (input == null || !input.requiresAttention) {
    return { requiresAttention: false };
  }
  return {
    requiresAttention: true,
    attentionReason: input.attentionReason,
    attentionTimestamp: new Date(input.attentionTimestamp),
  };
}

interface StreamEventFlags {
  shouldDispatchEvent: boolean;
  shouldNotifyWaiters: boolean;
}

type ActiveTurnTerminalDisposition = "closed_current" | "stale" | "untracked";

interface HandleStreamEventOptions {
  fromHistory?: boolean;
}

interface ManagedAgentBase {
  id: string;
  origin?: StoredAgentRecord["origin"];
  recoveryContextComplete?: StoredAgentRecord["recoveryContextComplete"];
  provider: AgentProvider;
  cwd: string;
  /**
   * Workspace this agent belongs to, stamped at creation. Independent of cwd:
   * cwd answers "where does it run", workspaceId answers "which workspace owns it".
   * Null/undefined for legacy agents created before ownership stamping.
   */
  workspaceId?: string;
  owner?: AgentOwner;
  capabilities: AgentCapabilityFlags;
  config: AgentSessionConfig;
  runtimeInfo?: AgentRuntimeInfo;
  createdAt: Date;
  updatedAt: Date;
  availableModes: AgentMode[];
  features?: AgentFeature[];
  currentModeId: string | null;
  pendingPermissions: Map<string, AgentPermissionRequest>;
  bufferedPermissionResolutions: Map<
    string,
    Extract<AgentStreamEvent, { type: "permission_resolved" }>
  >;
  inFlightPermissionResponses: Set<string>;
  pendingReplacement: boolean;
  persistence: AgentPersistenceHandle | null;
  historyPrimed: boolean;
  lastUserMessageAt: Date | null;
  activeTurnId: string | null;
  activeTurnStartedAt: Date | null;
  lastUsage?: AgentUsage;
  lastError?: string;
  lastSettledTurn?: {
    turnId: string;
    outcome: "completed" | "canceled" | "failed";
  };
  attention: AttentionState;
  foregroundTurnWaiters: Set<ForegroundTurnWaiter>;
  finalizedForegroundTurnIds: Set<string>;
  unsubscribeSession: (() => void) | null;
  /**
   * Internal agents are hidden from listings and don't trigger notifications.
   */
  internal?: boolean;
  /**
   * User-defined labels for categorizing agents (e.g., { surface: "workspace" }).
   */
  labels: Record<string, string>;
}

type ManagedAgentWithSession = ManagedAgentBase & {
  session: AgentSession;
};

type ManagedAgentInitializing = ManagedAgentWithSession & {
  lifecycle: "initializing";
  activeForegroundTurnId: null;
};

type ManagedAgentIdle = ManagedAgentWithSession & {
  lifecycle: "idle";
  activeForegroundTurnId: null;
};

type ManagedAgentRunning = ManagedAgentWithSession & {
  lifecycle: "running";
  activeForegroundTurnId: string | null;
};

type ManagedAgentError = ManagedAgentWithSession & {
  lifecycle: "error";
  activeForegroundTurnId: null;
  lastError: string;
};

type ManagedAgentClosed = ManagedAgentBase & {
  lifecycle: "closed";
  session: null;
  activeForegroundTurnId: null;
};

export type ManagedAgent =
  | ManagedAgentInitializing
  | ManagedAgentIdle
  | ManagedAgentRunning
  | ManagedAgentError
  | ManagedAgentClosed;

export type AgentLifecycleSnapshot = Pick<ManagedAgent, "id" | "cwd" | "lifecycle">;

export interface AgentMetricsSnapshot {
  total: number;
  subscriptionCount: number;
  byLifecycle: Record<string, number>;
  withActiveForegroundTurn: number;
  timelineStats: {
    totalItems: number;
    maxItemsPerAgent: number;
  };
}

type ActiveManagedAgent =
  | ManagedAgentInitializing
  | ManagedAgentIdle
  | ManagedAgentRunning
  | ManagedAgentError;

type LiveManagedAgent = ActiveManagedAgent;
type AgentLabelPatch = Record<string, string | null>;

function attachManagedTurnIdentity(
  agent: ActiveManagedAgent,
  event: AgentStreamEvent,
  fromHistory: boolean,
): { event: AgentStreamEvent; turnId: string | undefined } {
  const existingTurnId = getAgentStreamEventTurnId(event);
  if (fromHistory || existingTurnId !== undefined) {
    return { event, turnId: existingTurnId };
  }
  switch (event.type) {
    case "turn_started": {
      const turnId =
        agent.activeForegroundTurnId ?? agent.activeTurnId ?? `autonomous-${randomUUID()}`;
      return { event: { ...event, turnId }, turnId };
    }
    case "turn_completed":
    case "turn_failed":
    case "turn_canceled": {
      const turnId = agent.activeForegroundTurnId ?? agent.activeTurnId ?? undefined;
      return turnId ? { event: { ...event, turnId }, turnId } : { event, turnId };
    }
    case "timeline": {
      // Live provider items belong to the foreground turn that owns their dispatch.
      // History deliberately keeps absent IDs so old persisted rows retain legacy grouping.
      const turnId = agent.activeForegroundTurnId ?? agent.activeTurnId ?? undefined;
      return turnId ? { event: { ...event, turnId }, turnId } : { event, turnId };
    }
    default:
      return { event, turnId: undefined };
  }
}

function normalizeProviderStreamEvent(event: AgentStreamEvent): AgentStreamEvent {
  if (event.type !== "timeline") return event;
  const item = limitAgentTimelineItemContent(event.item);
  if (item.type !== "user_message") return { ...event, item };
  const providerMessage = { ...item };
  delete providerMessage.author;
  return { ...event, item: providerMessage };
}

function withAuthoredMessageId<T extends AgentRunOptions>(options?: T): T | undefined {
  if (!options?.messageAuthor || options.clientMessageId) return options;
  return { ...options, clientMessageId: `msg_${randomUUID()}` };
}

function providerRunOptions<T extends AgentRunOptions>(
  options?: T,
): Omit<T, "messageAuthor"> | undefined {
  if (!options) return undefined;
  const providerOptions = { ...options };
  delete providerOptions.messageAuthor;
  return providerOptions;
}

function recoveryRunOptions(input: {
  options?: AgentRunOptions;
  handoff?: boolean;
  admission(): void;
}): AgentRunOptions | undefined {
  const options = providerRunOptions(input.options);
  return input.handoff ? { ...options, recoveryStartupAdmission: input.admission } : options;
}

interface WriteLabelsResult {
  record: StoredAgentRecord | null;
  live: boolean;
}

interface AgentMetadataPatch {
  title?: string;
  labels?: AgentLabelPatch;
}

const SYSTEM_ERROR_PREFIX = "[System Error]";

function isSystemErrorAssistantText(text: string): boolean {
  return text.trimStart().startsWith(SYSTEM_ERROR_PREFIX);
}

function attachPersistenceCwd(
  handle: AgentPersistenceHandle | null,
  cwd: string,
): AgentPersistenceHandle | null {
  if (!handle) {
    return null;
  }
  return {
    ...handle,
    metadata: {
      ...handle.metadata,
      cwd,
    },
  };
}

interface SubscriptionRecord {
  callback: AgentSubscriber;
  agentId: string | null;
}

interface SteerEventBarrier {
  events: AgentStreamEvent[];
}

const BUSY_STATUSES: Set<AgentLifecycleStatus> = new Set(["initializing", "running"]);
const AgentIdSchema = z.guid();

function isAgentBusy(status: AgentLifecycleStatus): boolean {
  return BUSY_STATUSES.has(status);
}

function isTurnTerminalEvent(event: AgentStreamEvent): boolean {
  return (
    event.type === "turn_completed" ||
    event.type === "turn_failed" ||
    event.type === "turn_canceled"
  );
}

function abortMessage(reason: unknown, fallbackMessage: string): string {
  if (typeof reason === "string") return reason;
  if (reason instanceof Error) return reason.message;
  return fallbackMessage;
}

function createAbortError(signal: AbortSignal | undefined, fallbackMessage: string): Error {
  const message = abortMessage(signal?.reason, fallbackMessage);
  return Object.assign(new Error(message), { name: "AbortError" });
}

function validateAgentId(agentId: string, source: string): string {
  const result = AgentIdSchema.safeParse(agentId);
  if (!result.success) {
    throw new Error(`${source}: agentId must be a UUID`);
  }
  return result.data;
}

function applyLabelPatch(
  labels: Record<string, string>,
  patch: AgentLabelPatch,
): Record<string, string> {
  const nextLabels = { ...labels };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete nextLabels[key];
    } else {
      nextLabels[key] = value;
    }
  }
  return nextLabels;
}

function buildExplicitTimelineSeedForRegister(
  now: Date,
  options:
    | {
        timeline?: AgentTimelineItem[];
        timelineRows?: AgentTimelineRow[];
        timelineNextSeq?: number;
        createdAt?: Date;
        updatedAt?: Date;
      }
    | undefined,
): SeedAgentTimelineOptions | null {
  const hasTimeline = Boolean(options?.timeline?.length);
  const hasTimelineRows = Boolean(options?.timelineRows?.length);
  const hasTimelineNextSeq = options?.timelineNextSeq !== undefined;
  if (!hasTimeline && !hasTimelineRows && !hasTimelineNextSeq) {
    return null;
  }
  return {
    items: options?.timeline,
    rows: options?.timelineRows,
    nextSeq: options?.timelineNextSeq,
    timestamp: (options?.updatedAt ?? options?.createdAt ?? now).toISOString(),
  };
}

function buildImportedTimelineRows(entries: readonly ImportedTimelineEntry[]): AgentTimelineRow[] {
  const rows: AgentTimelineRow[] = [];
  for (const entry of entries) {
    if (entry.item.type === "user_message" && isSystemInjectedEnvelope(entry.item.text)) {
      continue;
    }
    rows.push({
      seq: rows.length + 1,
      timestamp: entry.timestamp ?? new Date().toISOString(),
      item: limitAgentTimelineItemContent(entry.item),
    });
  }
  return rows;
}

function resolveImportedAgentTitle(
  config: AgentSessionConfig,
  timelineRows: readonly AgentTimelineRow[],
): string | null {
  const initialPrompt = getFirstUserMessageTextFromRows(timelineRows);
  if (!initialPrompt) {
    return null;
  }
  const { explicitTitle, provisionalTitle } = resolveCreateAgentTitles({
    configTitle: config.title,
    initialPrompt,
  });
  return explicitTitle ?? provisionalTitle ?? null;
}

function getFirstUserMessageTextFromRows(rows: readonly AgentTimelineRow[]): string | null {
  for (const row of rows) {
    const item = row.item;
    if (item.type !== "user_message") {
      continue;
    }
    const text = item.text.trim();
    if (text) {
      return text;
    }
  }
  return null;
}

function shouldDetachFromArchivedParent(
  parent: StoredAgentRecord,
  child: StoredAgentRecord,
): boolean {
  const isCrossWorkspace =
    parent.workspaceId !== undefined &&
    child.workspaceId !== undefined &&
    parent.workspaceId !== child.workspaceId;
  return isCrossWorkspace || hasOpenAgentTab(child.labels);
}

function detachedAgentLabelPatch(labels: Record<string, string>): AgentLabelPatch {
  const patch: AgentLabelPatch = { [PARENT_AGENT_ID_LABEL]: null };
  for (const label of Object.keys(labels)) {
    if (isOpenAgentTabLabel(label)) {
      patch[label] = null;
    }
  }
  return patch;
}

export class AgentManager {
  private readonly recoveryControls = new Map<
    string,
    {
      operation: "goal_completion" | "result_reconciliation";
      requestId: string;
      fence: string;
      authority?: FactoryWorkAuthority;
      control: { canceled: boolean; cleanupConfirmed: boolean; revocation?: Promise<void> };
      result: Promise<import("@openkals/protocol/messages").AgentRecoveryRetainedTurnEvidence>;
      done: Promise<void>;
    }
  >();
  private readonly recoveryControlEpochs = new Map<string, object>();
  private advanceRecoveryControl(agentId: string) {
    const epoch = {};
    this.recoveryControlEpochs.set(agentId, epoch);
    return {
      epoch,
      persisted: this.registry?.invalidateRecoveryControl(agentId) ?? Promise.resolve(),
    };
  }

  private readonly clients = new Map<AgentProvider, AgentClient>();
  private readonly providerEnabled = new Map<AgentProvider, boolean>();
  private readonly providerDefinitions = new Map<AgentProvider, ProviderEnabledFlag>();
  readonly #agents = new Map<string, LiveManagedAgent>();
  private readonly timelineStore = new InMemoryAgentTimelineStore();
  private readonly providerSubagents = new ProviderSubagentStore();
  private readonly agentsAwaitingInitialSnapshotPersist = new Set<string>();
  private readonly sessionEventTails = new Map<string, Promise<void>>();
  private readonly steerEventBarriers = new Map<string, SteerEventBarrier>();
  private readonly foregroundMutationTails = new Map<string, Promise<void>>();
  readonly #runs = new AgentRunState();
  private readonly subscribers = new Set<SubscriptionRecord>();
  private readonly idFactory: () => string;
  private readonly registry?: AgentStorage;
  private readonly durableTimelineStore?: AgentTimelineStore;
  private readonly durableTimelineBuffer?: DurableTimelineBuffer;
  private readonly previousStatuses = new Map<string, AgentLifecycleStatus>();
  private readonly backgroundTasks = new Set<Promise<void>>();
  private readonly agentRegistrationTasks = new Set<Promise<void>>();
  private readonly inFlightAgentCloses = new Map<string, Promise<void>>();
  private readonly modelSelections = new WeakMap<
    ActiveManagedAgent,
    { revision: number; pending: number }
  >();
  private readonly sessionHandoffs = new Map<string, SessionHandoffState>();
  private readonly quotaRecoveryReservations = new Map<string, QuotaRecoveryReservation>();
  readonly #lifecycleMutationTails = new Map<string, Promise<void>>();
  private readonly agentStreamCoalescer: AgentStreamCoalescer;
  private mcpBaseUrl: string | null;
  private readonly mcpAuthToken: string | null;
  private openkalsToolsEnabled = true;
  private openkalsToolCatalogFactory: openKalsToolCatalogFactory | null = null;
  private appendSystemPrompt: string;
  private onAgentAttention?: AgentAttentionCallback;
  private onAgentArchived?: AgentArchivedCallback;
  private onWorkspaceStateMayHaveChanged?: (params: { cwd: string }) => void;
  private logger: Logger;
  private readonly rescueTimeouts: Required<AgentManagerRescueTimeouts>;
  private readonly beforeSteerUnavailableFallback?: AgentManagerOptions["beforeSteerUnavailableFallback"];
  private acceptingAgentRegistrations = true;
  readonly #factoryWorkAuthorityVerifier?: FactoryWorkAuthorityVerifier;
  readonly #factoryPiReservations?: FactoryPiReservations;
  readonly #factoryPiTurnResults?: FactoryPiTurnResults;
  readonly #factorySessionTokens = new Map<string, object>();
  readonly #factoryGoalOwnership = new Map<string, { owner: string; goal: unknown }>();
  readonly #factoryRegistrations = new Set<string>();
  readonly #factorySessionsInitializing = new Set<string>();
  readonly #factoryWorkDispatches = new Map<string, Map<string, FactoryTurnEvidence>>();

  constructor(options: AgentManagerOptions) {
    this.#factoryWorkAuthorityVerifier = options.factoryWorkAuthorityVerifier;
    this.#factoryPiReservations = options.factoryPiReservations;
    this.#factoryPiTurnResults = options.factoryPiReservations
      ? new FactoryPiTurnResults(options.factoryPiReservations)
      : undefined;
    this.idFactory = options?.idFactory ?? (() => randomUUID());
    this.registry = options?.registry;
    this.durableTimelineStore = options?.durableTimelineStore;
    this.onAgentAttention = options?.onAgentAttention;
    this.onWorkspaceStateMayHaveChanged = options?.onWorkspaceStateMayHaveChanged;
    this.mcpBaseUrl = options?.mcpBaseUrl ?? null;
    this.mcpAuthToken = options?.mcpAuthToken ?? null;
    this.configureopenKalsTools(options);
    this.appendSystemPrompt = options.appendSystemPrompt ?? "";
    this.logger = options.logger.child({ module: "agent", component: "agent-manager" });
    this.durableTimelineBuffer = this.createDurableTimelineBuffer(options);
    this.rescueTimeouts = {
      reloadSessionCloseMs:
        options.rescueTimeouts?.reloadSessionCloseMs ?? RELOAD_SESSION_CLOSE_TIMEOUT_MS,
      interruptSessionMs:
        options.rescueTimeouts?.interruptSessionMs ?? INTERRUPT_SESSION_TIMEOUT_MS,
    };
    this.beforeSteerUnavailableFallback = options.beforeSteerUnavailableFallback;
    this.agentStreamCoalescer = new AgentStreamCoalescer({
      windowMs: options.agentStreamCoalesceWindowMs ?? AGENT_STREAM_COALESCE_DEFAULT_WINDOW_MS,
      timers: { setTimeout, clearTimeout },
      onFlush: ({ agentId, item, provider, turnId }) => {
        const event = this.recordAndDispatchTimelineItem(agentId, item, provider, turnId);
        this.notifyForegroundTurnWaiters(agentId, event);
      },
    });
    this.updateProviderRegistry({
      providerDefinitions: options.providerDefinitions ?? {},
      clients: options.clients ?? {},
    });
  }

  private createDurableTimelineBuffer(
    options: AgentManagerOptions,
  ): DurableTimelineBuffer | undefined {
    if (!this.durableTimelineStore) return undefined;
    return new DurableTimelineBuffer(
      this.durableTimelineStore,
      options.durableTimelineCoalesceWindowMs ?? 25,
      options.durableTimelineTimers ?? { setTimeout, clearTimeout },
      (agentId, error) => {
        this.logger.error({ err: error, agentId }, "Failed to persist queued timeline rows");
      },
    );
  }

  private configureopenKalsTools(options: AgentManagerOptions): void {
    this.openkalsToolsEnabled = options.openkalsToolsEnabled ?? true;
    this.openkalsToolCatalogFactory = options.openkalsToolCatalogFactory ?? null;
  }

  registerClient(provider: AgentProvider, client: AgentClient): void {
    this.clients.set(provider, client);
  }

  updateProviderRegistry(input: {
    providerDefinitions: ProviderEnabledMap;
    clients: ProviderClientMap;
  }): void {
    this.providerEnabled.clear();
    this.providerDefinitions.clear();
    for (const [provider, definition] of Object.entries(input.providerDefinitions)) {
      if (definition) {
        this.providerEnabled.set(provider, definition.enabled);
        this.providerDefinitions.set(provider, definition);
      }
    }

    this.clients.clear();
    for (const [provider, client] of Object.entries(input.clients)) {
      if (client) {
        this.clients.set(provider, client);
      }
    }
  }

  getRegisteredProviderIds(): AgentProvider[] {
    return Array.from(this.clients.keys());
  }

  setAgentAttentionCallback(callback: AgentAttentionCallback): void {
    this.onAgentAttention = callback;
  }

  setAgentArchivedCallback(callback: AgentArchivedCallback): void {
    this.onAgentArchived = callback;
  }

  setMcpBaseUrl(url: string | null): void {
    this.mcpBaseUrl = url;
  }

  prepareForShutdown(): void {
    this.acceptingAgentRegistrations = false;
    for (const id of this.quotaRecoveryReservations.keys()) this.cancelReservedQuotaRecovery(id);
  }

  setopenKalsToolsEnabled(enabled: boolean): void {
    this.openkalsToolsEnabled = enabled;
  }

  setopenKalsToolCatalogFactory(factory: openKalsToolCatalogFactory | null): void {
    this.openkalsToolCatalogFactory = factory;
  }

  /**
   * Capability token the daemon's own MCP clients must present to the Agent MCP
   * endpoint when a daemon password is configured. Read by the per-client
   * session to authenticate its own MCP connection. Stays in the daemon — never
   * sent to remote clients.
   */
  getMcpAuthToken(): string | null {
    return this.mcpAuthToken;
  }

  setAppendSystemPrompt(prompt: string | null | undefined): void {
    this.appendSystemPrompt = prompt ?? "";
  }

  public getMetricsSnapshot(): AgentMetricsSnapshot {
    const byLifecycle: Record<string, number> = {};
    let withActiveForegroundTurn = 0;
    let totalItems = 0;
    let maxItemsPerAgent = 0;

    for (const agent of this.#agents.values()) {
      byLifecycle[agent.lifecycle] = (byLifecycle[agent.lifecycle] ?? 0) + 1;

      if (agent.activeForegroundTurnId !== null) {
        withActiveForegroundTurn++;
      }

      if (!this.timelineStore.has(agent.id)) {
        continue;
      }

      const len = this.timelineStore.getItems(agent.id).length;
      totalItems += len;
      if (len > maxItemsPerAgent) {
        maxItemsPerAgent = len;
      }
    }

    return {
      total: this.#agents.size,
      subscriptionCount: this.subscribers.size,
      byLifecycle,
      withActiveForegroundTurn,
      timelineStats: {
        totalItems,
        maxItemsPerAgent,
      },
    };
  }

  private touchUpdatedAt(agent: ManagedAgent): Date {
    const nowMs = Date.now();
    const previousMs = agent.updatedAt.getTime();
    const nextMs = nowMs > previousMs ? nowMs : previousMs + 1;
    const next = new Date(nextMs);
    agent.updatedAt = next;
    return next;
  }

  private nextStoredUpdatedAt(record: StoredAgentRecord): string {
    const previousMs = Date.parse(record.updatedAt);
    const nowMs = Date.now();
    const nextMs = nowMs > previousMs ? nowMs : previousMs + 1;
    return new Date(nextMs).toISOString();
  }

  hasInFlightRun(agentId: string): boolean {
    if (this.recoveryControls.has(agentId)) return true;
    if (this.quotaRecoveryReservations.has(agentId)) return true;
    if (this.sessionHandoffs.has(agentId)) return true;
    const agent = this.#agents.get(agentId);
    if (!agent) {
      return false;
    }

    return (
      agent.lifecycle === "running" ||
      Boolean(agent.activeForegroundTurnId) ||
      this.#runs.hasRun(agentId)
    );
  }

  subscribe(callback: AgentSubscriber, options?: SubscribeOptions): () => void {
    const targetAgentId =
      options?.agentId == null ? null : validateAgentId(options.agentId, "subscribe");
    const record: SubscriptionRecord = {
      callback,
      agentId: targetAgentId,
    };
    this.subscribers.add(record);

    if (options?.replayState !== false) {
      if (record.agentId) {
        const agent = this.#agents.get(record.agentId);
        if (agent) {
          callback({
            type: "agent_state",
            agent: { ...agent },
          });
        }
      } else {
        // For global subscribers, skip internal agents during replay
        for (const agent of this.#agents.values()) {
          if (agent.internal) {
            continue;
          }
          callback({
            type: "agent_state",
            agent: { ...agent },
          });
        }
      }
    }

    return () => {
      this.subscribers.delete(record);
    };
  }

  subscriptionCount(): number {
    return this.subscribers.size;
  }

  listAgents(): ManagedAgent[] {
    return Array.from(this.#agents.values())
      .filter((agent) => !agent.internal)
      .map((agent) => Object.assign({}, agent));
  }

  async listImportableSessions(
    options?: ImportablePersistedAgentQueryOptions,
  ): Promise<ManagedImportableProviderSession[]> {
    const providerEntries = Array.from(this.clients.entries()).filter(
      ([provider, client]) =>
        client.capabilities.supportsSessionListing &&
        !!client.listImportableSessions &&
        this.isProviderImportable(provider, options?.providerFilter),
    );
    const sessionLists = await Promise.all(
      providerEntries.map(async ([provider, client]) => {
        try {
          return (
            await client.listImportableSessions!({
              limit: options?.limit,
              cwd: options?.cwd,
            })
          ).map((session) => Object.assign(session, { provider }));
        } catch (error) {
          this.logger.warn(
            { err: error, provider },
            "Failed to list importable sessions for provider",
          );
          return [];
        }
      }),
    );
    const sessions: ManagedImportableProviderSession[] = sessionLists.flat();

    const limit = options?.limit ?? 20;
    return sessions
      .sort((a, b) => b.lastActivityAt.getTime() - a.lastActivityAt.getTime())
      .slice(0, limit);
  }

  private isProviderImportable(
    provider: AgentProvider,
    providerFilter: Set<string> | undefined,
  ): boolean {
    if (this.providerEnabled.get(provider) === false) {
      return false;
    }
    if (providerFilter && !providerFilter.has(provider)) {
      return false;
    }
    return true;
  }

  async listProviderAvailability(): Promise<ProviderAvailability[]> {
    return Promise.all(
      Array.from(this.clients.keys()).map((provider) => this.getProviderAvailability(provider)),
    );
  }

  async getProviderAvailability(provider: AgentProvider): Promise<ProviderAvailability> {
    const client = this.clients.get(provider);
    if (!client) {
      return {
        provider,
        available: false,
        error: `No client registered for provider '${provider}'`,
      };
    }

    try {
      const available = await client.isAvailable();
      return {
        provider,
        available,
        error: null,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn({ err: error, provider }, "Failed to check provider availability");
      return {
        provider,
        available: false,
        error: message,
      };
    }
  }

  async listDraftCommands(config: AgentSessionConfig): Promise<AgentSlashCommand[]> {
    const normalizedConfig = await this.normalizeConfig(config, { resolveDefaultModel: false });
    const client = this.requireClient(normalizedConfig.provider);
    if (!normalizedConfig.model) {
      return [];
    }
    const available = await client.isAvailable();
    if (!available) {
      throw new Error(
        `Provider '${normalizedConfig.provider}' is not available. Please ensure the CLI is installed.`,
      );
    }

    if (client.listCommands) {
      return await client.listCommands(normalizedConfig);
    }

    const session = await client.createSession(normalizedConfig);
    try {
      if (!session.listCommands) {
        throw new Error(
          `Provider '${normalizedConfig.provider}' does not support listing commands`,
        );
      }
      return await session.listCommands();
    } finally {
      try {
        await session.close();
      } catch (error) {
        this.logger.warn(
          { err: error, provider: normalizedConfig.provider },
          "Failed to close draft command listing session",
        );
      }
    }
  }

  async listDraftFeatures(config: AgentSessionConfig): Promise<AgentFeature[]> {
    const normalizedConfig = await this.normalizeConfig(config, { resolveDefaultModel: false });
    const client = this.requireClient(normalizedConfig.provider);
    if (!normalizedConfig.model && !client.listFeatures) {
      return [];
    }
    const available = await client.isAvailable();
    if (!available) {
      throw new Error(
        `Provider '${normalizedConfig.provider}' is not available. Please ensure the CLI is installed.`,
      );
    }

    if (client.listFeatures) {
      return await client.listFeatures(normalizedConfig);
    }

    const session = await client.createSession(normalizedConfig);
    try {
      return session.features ?? [];
    } finally {
      try {
        await session.close();
      } catch (error) {
        this.logger.warn(
          { err: error, provider: normalizedConfig.provider },
          "Failed to close draft feature listing session",
        );
      }
    }
  }

  getAgent(id: string): ManagedAgent | null {
    const agent = this.#agents.get(id) ?? this.sessionHandoffs.get(id)?.source;
    return agent ? { ...agent } : null;
  }

  async getAgentLifecycleSnapshot(agentId: string): Promise<AgentLifecycleSnapshot | null> {
    const agent = this.getAgent(agentId);
    if (agent) return agent;
    const record = await this.registry?.get(agentId);
    return record ? { id: record.id, cwd: record.cwd, lifecycle: "closed" } : null;
  }

  async waitForAgentClose(agentId: string): Promise<void> {
    await this.recoveryControls.get(agentId)?.done.catch(() => undefined);
    await this.inFlightAgentCloses?.get(agentId)?.catch(() => undefined);
  }

  reserveQuotaRecovery(agentId: string, cancel: () => void): object | null {
    const source = this.#agents.get(agentId);
    if (
      !source?.session ||
      this.quotaRecoveryReservations.has(agentId) ||
      this.sessionHandoffs.has(agentId)
    )
      return null;
    const token = Object.freeze({});
    this.quotaRecoveryReservations.set(agentId, { token, session: source.session, cancel });
    return token;
  }

  getReservedQuotaSource(agentId: string, token: object): ManagedAgent | null {
    const pending = this.quotaRecoveryReservations.get(agentId);
    const handoff = this.sessionHandoffs.get(agentId);
    if (pending?.token === token) {
      const source = this.#agents.get(agentId);
      return source?.session === pending.session ? { ...source } : null;
    }
    if (handoff?.reservation === token && !handoff.canceled) return { ...handoff.source };
    return null;
  }

  releaseQuotaRecovery(agentId: string, token: object): void {
    if (this.quotaRecoveryReservations.get(agentId)?.token === token)
      this.quotaRecoveryReservations.delete(agentId);
  }

  cancelQuotaRecovery(agentId: string, token: object): void {
    if (this.quotaRecoveryReservations.get(agentId)?.token === token)
      this.cancelReservedQuotaRecovery(agentId);
    const handoff = this.sessionHandoffs.get(agentId);
    if (handoff?.reservation === token) handoff.canceled = true;
  }

  private cancelReservedQuotaRecovery(agentId: string): boolean {
    const reserved = this.quotaRecoveryReservations.get(agentId);
    if (!reserved) return false;
    this.quotaRecoveryReservations.delete(agentId);
    reserved.cancel();
    return true;
  }

  async waitForAgentRunSettlement(agentId: string): Promise<void> {
    await this.#runs.getRun(agentId)?.settledPromise;
  }

  getTimeline(id: string): AgentTimelineItem[] {
    this.#requireAgent(id);
    return this.timelineStore.getItems(id);
  }

  async getTimelineRows(id: string): Promise<AgentTimelineRow[]> {
    this.#requireAgent(id);
    if (this.durableTimelineStore) {
      await this.durableTimelineBuffer?.flush(id);
      return await this.durableTimelineStore.getCommittedRows(id);
    }
    return this.timelineStore.getRows(id);
  }

  async tryFetchCompleteCommittedTimelineView(
    id: string,
    options?: AgentTimelineFetchOptions,
  ): Promise<AgentTimelineCompleteCommittedView | null> {
    await this.waitForAgentClose(id);
    return this.durableTimelineStore?.fetchCompleteCommittedView(id, options) ?? null;
  }

  fetchTimeline(id: string, options?: AgentTimelineFetchOptions): AgentTimelineFetchResult {
    this.#requireAgent(id);
    return this.timelineStore.fetch(id, options);
  }

  listProviderSubagents(parentAgentId: string): ProviderSubagentDescriptor[] {
    this.#requirePublicAgent(parentAgentId);
    return this.providerSubagents.list(parentAgentId);
  }

  listProviderSubagentActivity(): ProviderSubagentDescriptor[] {
    const publicParentIds = new Set(
      Array.from(this.#agents.values())
        .filter((agent) => !agent.internal)
        .map((agent) => agent.id),
    );
    return this.providerSubagents
      .listAll()
      .filter((subagent) => publicParentIds.has(subagent.parentAgentId));
  }

  getProviderSubagent(
    parentAgentId: string,
    subagentId: string,
  ): ProviderSubagentDescriptor | null {
    this.#requirePublicAgent(parentAgentId);
    return this.providerSubagents.get(parentAgentId, subagentId);
  }

  fetchProviderSubagentTimeline(
    parentAgentId: string,
    subagentId: string,
    options?: AgentTimelineFetchOptions,
  ): AgentTimelineFetchResult {
    this.#requirePublicAgent(parentAgentId);
    return this.providerSubagents.fetchTimeline(parentAgentId, subagentId, options);
  }

  createAgent(
    config: AgentSessionConfig,
    agentId: string | undefined,
    options: CreateAgentOptions,
  ): Promise<ManagedAgent> {
    const operation = () =>
      this.trackAgentRegistrationOperation(this.createAgentInternal(config, agentId, options));
    return agentId && config.providerOptions?.factorySessionGoal !== undefined
      ? this.reserveFactoryRegistration(agentId, operation)
      : operation();
  }

  private async reserveFactoryRegistration<T>(
    agentId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    if (this.#factoryRegistrations.has(agentId))
      throw new Error("Factory-managed agent registration is already in progress");
    this.#factoryRegistrations.add(agentId);
    try {
      return await operation();
    } finally {
      this.#factoryRegistrations.delete(agentId);
    }
  }

  private async createAgentInternal(
    config: AgentSessionConfig,
    agentId: string | undefined,
    options: CreateAgentOptions,
  ): Promise<ManagedAgent> {
    this.assertAcceptingAgentRegistrations();
    const factoryCreationAdmission = this.#factoryCreationAdmission(config, options);
    const resolvedAgentId = validateAgentId(agentId ?? this.idFactory(), "createAgent");
    this.assertNoSessionHandoff(resolvedAgentId);
    if (this.#agents.has(resolvedAgentId))
      throw new Error(`Agent with id ${resolvedAgentId} already exists`);
    const { storedConfig, launchConfig } = await this.prepareSessionConfig(
      { ...config, openkalsTools: options.openkalsTools ?? config.openkalsTools },
      resolvedAgentId,
      options?.env,
    );
    this.requireEnabledProvider(storedConfig.provider);
    const client = await this.requireAvailableClient({
      provider: storedConfig.provider,
    });
    if (factoryCreationAdmission) {
      const supported = await client.supportsFactorySessionGoals?.().catch(() => false);
      factoryCreationAdmission();
      if (!supported)
        throw new Error("Factory Pi goals require a verified compatible Pi installation.");
    }
    const reserved = factoryCreationAdmission
      ? await this.#reserveFactoryPiSession(storedConfig, resolvedAgentId, options)
      : undefined;
    if (reserved && !reserved.created)
      return await this.#runLifecycleMutation(reserved.reservation.agentId, () =>
        this.#reuseFactoryPiSession(reserved.reservation, options),
      );
    await this.deleteAgentState(resolvedAgentId);
    const launchContext = await this.#buildLaunchContext(
      resolvedAgentId,
      client,
      storedConfig.cwd,
      options?.env,
      storedConfig.openkalsTools,
      storedConfig.providerOptions?.factorySessionGoal !== undefined,
    );
    const providerLaunchConfig = this.resolveProviderLaunchConfig(launchConfig, launchContext);
    if (factoryCreationAdmission) {
      launchContext.factoryCreationAdmission = factoryCreationAdmission;
      launchContext.factorySessionReservation = reserved!.reservation;
      try {
        factoryCreationAdmission();
      } catch {
        throw new Error(
          "[PI_FACTORY_GOAL_ATTEMPT_UNCERTAIN] Factory creation was interrupted after reservation; manual recovery is required.",
        );
      }
    }
    const createOptions = this.buildCreateSessionOptions(options);
    factoryCreationAdmission?.();
    const session = await client.createSession(providerLaunchConfig, launchContext, createOptions);
    try {
      factoryCreationAdmission?.();
    } catch {
      if (session.failFactoryGoalSetup)
        return await session.failFactoryGoalSetup(launchContext.factorySessionToken);
      throw new Error(
        "[PI_FACTORY_GOAL_CLEANUP_UNCONFIRMED] Factory creation authority was revoked and process cleanup could not be confirmed.",
      );
    }
    await this.requireExternalMcpSupport(session, storedConfig);
    return this.#registerSession(session, storedConfig, resolvedAgentId, {
      origin: "created",
      recoveryContextComplete: true,
      labels: options.labels,
      initialTitle: options.initialTitle,
      workspaceId: options.workspaceId,
      owner: options.owner,
      historyPrimed: true,
      creationAdmission: factoryCreationAdmission,
    });
  }

  async #reserveFactoryPiSession(
    config: AgentSessionConfig,
    agentId: string,
    options: CreateAgentOptions,
  ): Promise<{ reservation: FactoryPiReservation; created: boolean }> {
    const store = this.#factoryPiReservations;
    if (!store || !options.factoryGoalOwner)
      throw new Error("Factory Pi durable reservations are unavailable");
    const attempt = z
      .object({ version: z.literal(1), attemptId: z.string().min(1).max(256) })
      .strict()
      .parse(config.providerOptions?.factorySessionAttempt);
    const goal = PiFactorySessionGoalSchema.parse(config.providerOptions?.factorySessionGoal);
    return store.reserve({
      owner: options.factoryGoalOwner,
      attemptId: attempt.attemptId,
      agentId,
      cwd: config.cwd,
      workspaceId: options.workspaceId ?? null,
      model: config.model ?? null,
      scope: goal.scope,
      goalId: goal.goalId,
      generation: goal.generation,
      objectiveDigest: goal.objectiveDigest,
      factoryId: goal.scope === "intake" ? null : goal.factoryId,
      stationId: goal.scope === "station" ? goal.stationId : null,
      intakeId: goal.scope === "intake" ? goal.intakeId : null,
    });
  }

  async #reuseFactoryPiSession(
    reservation: FactoryPiReservation,
    options: CreateAgentOptions,
  ): Promise<ManagedAgent> {
    const agent = this.#agents.get(reservation.agentId);
    if (!agent && options.factoryWorkAuthority)
      return this.#restoreClosedFactoryPiSession(reservation, options.factoryWorkAuthority);
    if (
      !agent ||
      !options.factoryWorkAuthority ||
      this.#factorySessionsInitializing.has(reservation.agentId)
    )
      throw new Error(
        "[PI_FACTORY_GOAL_ATTEMPT_UNCERTAIN] Existing Factory Pi attempt cannot be safely recovered.",
      );
    const expected = this.#requireFactoryWorkOwner(agent, options.factoryWorkAuthority);
    const persistence = agent.session.describePersistence();
    if (
      agent.session.id !== reservation.sessionId ||
      !persistence?.nativeHandle ||
      typeof persistence.nativeHandle !== "string" ||
      dirname(resolve(persistence.nativeHandle)) !== reservation.sessionDir
    )
      throw new Error(
        "[PI_FACTORY_GOAL_ATTEMPT_UNCERTAIN] Existing Factory Pi session identity is unverified.",
      );
    try {
      if (!agent.session.getFactorySessionGoal) throw new Error("Goal inspection unavailable");
      const state = await agent.session.getFactorySessionGoal(
        this.#factorySessionTokens.get(agent.id),
        () => {
          this.#requireFactoryWorkOwner(agent, options.factoryWorkAuthority!);
        },
      );
      this.#requireFactoryWorkOwner(agent, options.factoryWorkAuthority);
      this.#validateFactoryGoalState(agent, expected, state);
    } catch {
      throw new Error(
        "[PI_FACTORY_GOAL_ATTEMPT_UNCERTAIN] Existing Factory Pi goal could not be verified.",
      );
    }
    return { ...agent };
  }

  async #loadFactoryPiSession(
    agentId: string,
    authority: FactoryWorkAuthority,
  ): Promise<ActiveManagedAgent> {
    if (this.#agents.has(agentId)) return this.#requireSessionAgent(agentId);
    const owner = this.#factoryWorkAuthorityVerifier?.owner(authority);
    if (!owner || !this.#factoryPiReservations)
      throw uncertainFactoryPiRecovery("Factory owner authority is missing or revoked.");
    const record = await this.requireRegistry().get(agentId);
    const attempt = z
      .object({ version: z.literal(1), attemptId: z.string().min(1).max(256) })
      .strict()
      .safeParse(record?.config?.providerOptions?.factorySessionAttempt);
    if (!attempt.success || record?.config?.providerOptions?.factoryGoalOwner !== owner)
      throw uncertainFactoryPiRecovery(
        "The saved Factory goal is owned by another plugin or has no reservation.",
      );
    const reservation = await this.#factoryPiReservations.get(owner, attempt.data.attemptId);
    if (reservation.agentId !== agentId)
      throw uncertainFactoryPiRecovery("The saved agent does not match its reservation.");
    await this.#restoreClosedFactoryPiSession(reservation, authority);
    return this.#requireSessionAgent(agentId);
  }

  async #restoreClosedFactoryPiSession(
    reservation: FactoryPiReservation,
    authority: FactoryWorkAuthority,
  ): Promise<ManagedAgent> {
    this.assertAcceptingAgentRegistrations();
    if (this.#factoryWorkAuthorityVerifier?.owner(authority) !== reservation.owner)
      throw uncertainFactoryPiRecovery("Factory owner authority is missing or revoked.");
    await this.inFlightAgentCloses.get(reservation.agentId);
    const registry = this.requireRegistry();
    const { record, handle } = await readClosedFactoryPiSession(registry, reservation);
    const config = buildStoredAgentConfig(record);
    const creationAdmission = this.#factoryCreationAdmission(config, {
      workspaceId: record.workspaceId,
      factoryGoalOwner: reservation.owner,
      factoryWorkAuthority: authority,
    })!;
    const admission = () => {
      creationAdmission();
      this.requireEnabledProvider("pi");
      this.assertAcceptingAgentRegistrations();
    };
    admission();
    const { storedConfig, launchConfig } = await this.prepareSessionConfig(config, record.id);
    const client = await this.requireAvailableClient({ provider: "pi" });
    if (!(await client.supportsFactorySessionGoals?.()))
      throw uncertainFactoryPiRecovery(
        "Factory Pi goals require a verified compatible Pi installation.",
      );
    const context = await this.#buildLaunchContext(
      record.id,
      client,
      storedConfig.cwd,
      undefined,
      storedConfig.openkalsTools,
      true,
    );
    context.factorySessionReservation = reservation;
    context.factoryCreationAdmission = admission;
    admission();
    this.assertAcceptingAgentRegistrations();
    if (!(await registry.claimFactoryPiResume(record)))
      throw uncertainFactoryPiRecovery("The saved shutdown receipt changed before recovery.");
    // A crash after this point must not leave a reusable clean-close receipt.
    admission();
    this.assertAcceptingAgentRegistrations();
    const session = await client.resumeSession(
      handle,
      this.resolveProviderLaunchConfig(launchConfig, context),
      context,
    );
    try {
      admission();
      const runtime = await session.getRuntimeInfo();
      if (reservation.model !== null && runtime.model !== reservation.model)
        throw uncertainFactoryPiRecovery(
          "Pi did not restore the reserved model; replacement work is withheld.",
        );
      admission();
      await this.requireExternalMcpSupport(session, storedConfig);
    } catch (error) {
      if (session.failFactoryGoalSetup) {
        try {
          return await session.failFactoryGoalSetup(context.factorySessionToken);
        } catch (cleanupError) {
          const reason = error instanceof Error ? error.message : "Factory recovery failed.";
          const cleanup =
            cleanupError instanceof Error
              ? cleanupError.message
              : "Process cleanup remains unconfirmed.";
          throw new Error(`${reason} ${cleanup}`, { cause: cleanupError });
        }
      }
      throw uncertainFactoryPiRecovery("Factory recovery lost authority after process creation.");
    }
    return this.#registerSession(session, storedConfig, record.id, {
      origin: record.origin,
      recoveryContextComplete: record.recoveryContextComplete,
      createdAt: new Date(record.createdAt),
      updatedAt: new Date(record.lastActivityAt ?? record.updatedAt),
      lastUserMessageAt: record.lastUserMessageAt ? new Date(record.lastUserMessageAt) : null,
      labels: record.labels,
      workspaceId: record.workspaceId,
      owner: record.owner,
      lastError: record.lastError ?? undefined,
      creationAdmission: admission,
    });
  }

  #factoryCreationAdmission(
    config: AgentSessionConfig,
    options: CreateAgentOptions,
  ): (() => void) | undefined {
    if (config.providerOptions?.factorySessionGoal !== undefined) {
      if (
        config.provider !== "pi" ||
        !options.factoryGoalOwner?.startsWith("plugin:") ||
        config.providerOptions.factoryGoalOwner !== options.factoryGoalOwner ||
        !options.factoryWorkAuthority ||
        this.#factoryWorkAuthorityVerifier?.owner(options.factoryWorkAuthority) !==
          options.factoryGoalOwner
      ) {
        throw new Error("Factory session goals require an authenticated plugin owner");
      }
      if (!this.#factoryPiReservations)
        throw new Error("Factory Pi durable reservations are unavailable");
      z.object({ version: z.literal(1), attemptId: z.string().min(1).max(256) })
        .strict()
        .parse(config.providerOptions.factorySessionAttempt);
      const creationOwner = options.factoryGoalOwner;
      const creationAuthority = options.factoryWorkAuthority;
      return () => {
        if (this.#factoryWorkAuthorityVerifier?.owner(creationAuthority) !== creationOwner)
          throw new Error("Factory creation authority is missing or revoked");
      };
    } else if (
      config.providerOptions?.factoryGoalOwner !== undefined ||
      config.providerOptions?.factorySessionAttempt !== undefined
    ) {
      throw new Error("A Factory goal owner requires a Factory session goal");
    }
    return undefined;
  }

  private buildCreateSessionOptions(options?: {
    persistSession?: boolean;
  }): AgentCreateSessionOptions | undefined {
    return options?.persistSession === undefined
      ? undefined
      : { persistSession: options.persistSession };
  }

  // Reconstruct an agent from provider persistence. Callers should explicitly
  // hydrate timeline history after resume.
  resumeAgentFromPersistence(
    handle: AgentPersistenceHandle,
    overrides?: Partial<AgentSessionConfig>,
    agentId?: string,
    options?: {
      origin?: StoredAgentRecord["origin"];
      recoveryContextComplete?: StoredAgentRecord["recoveryContextComplete"];
      createdAt?: Date;
      updatedAt?: Date;
      lastUserMessageAt?: Date | null;
      labels?: Record<string, string>;
      workspaceId?: string;
      owner?: AgentOwner;
    },
    resumeOptions?: AgentResumeSessionOptions,
  ): Promise<ManagedAgent> {
    const operation = () =>
      this.trackAgentRegistrationOperation(
        this.resumeAgentFromPersistenceInternal(handle, overrides, agentId, options, resumeOptions),
      );
    return agentId &&
      (handle.metadata?.factorySessionGoal !== undefined ||
        overrides?.providerOptions?.factorySessionGoal !== undefined)
      ? this.reserveFactoryRegistration(agentId, operation)
      : operation();
  }

  private async resumeAgentFromPersistenceInternal(
    handle: AgentPersistenceHandle,
    overrides?: Partial<AgentSessionConfig>,
    agentId?: string,
    options?: {
      origin?: StoredAgentRecord["origin"];
      recoveryContextComplete?: StoredAgentRecord["recoveryContextComplete"];
      createdAt?: Date;
      updatedAt?: Date;
      lastUserMessageAt?: Date | null;
      labels?: Record<string, string>;
      workspaceId?: string;
      owner?: AgentOwner;
    },
    resumeOptions?: AgentResumeSessionOptions,
  ): Promise<ManagedAgent> {
    this.assertAcceptingAgentRegistrations();
    // Provider cleanup fences can permit lazy history hydration. An unknown cross-provider
    // creation must be withheld before any adapter can launch the old native session.
    if (handle.metadata?.runtimeSessionHandoffUnconfirmed === true)
      throw new Error(
        "Runtime cleanup is unconfirmed. Inspect the remaining work before resuming this agent.",
      );
    const resolvedAgentId = validateAgentId(
      agentId ?? this.idFactory(),
      "resumeAgentFromPersistence",
    );
    this.assertNoSessionHandoff(resolvedAgentId);
    if (this.#agents.has(resolvedAgentId))
      throw new Error(`Agent with id ${resolvedAgentId} already exists`);
    const metadata = (handle.metadata ?? {}) as Partial<AgentSessionConfig>;
    const mergedConfig = {
      ...metadata,
      ...overrides,
      provider: handle.provider,
    } as AgentSessionConfig;
    const { storedConfig, launchConfig } = await this.prepareSessionConfig(
      mergedConfig,
      resolvedAgentId,
    );
    if (storedConfig.providerOptions?.factorySessionGoal !== undefined)
      throw new Error(
        "[PI_FACTORY_GOAL_ATTEMPT_UNCERTAIN] Factory Pi resume requires verified process-tree recovery.",
      );

    const client = this.requireClient(handle.provider);
    const available = await client.isAvailable();
    if (!available) {
      throw new Error(
        `Provider '${handle.provider}' is not available. Please ensure the CLI is installed.`,
      );
    }
    const launchContext = await this.#buildLaunchContext(
      resolvedAgentId,
      client,
      storedConfig.cwd,
      undefined,
      storedConfig.openkalsTools,
      storedConfig.providerOptions?.factorySessionGoal !== undefined,
    );
    const providerLaunchConfig = this.resolveProviderLaunchConfig(launchConfig, launchContext);
    const session = await client.resumeSession(
      handle,
      providerLaunchConfig,
      launchContext,
      resumeOptions,
    );
    await this.requireExternalMcpSupport(session, storedConfig);
    return this.#registerSession(session, storedConfig, resolvedAgentId, {
      ...options,
      persistence: handle,
    });
  }

  importProviderSession(input: {
    provider: AgentProvider;
    providerHandleId: string;
    cwd: string;
    workspaceId: string;
    labels?: Record<string, string>;
  }): Promise<ManagedAgent> {
    return this.trackAgentRegistrationOperation(this.importProviderSessionInternal(input));
  }

  private async importProviderSessionInternal(input: {
    provider: AgentProvider;
    providerHandleId: string;
    cwd: string;
    workspaceId: string;
    labels?: Record<string, string>;
  }): Promise<ManagedAgent> {
    this.assertAcceptingAgentRegistrations();
    const resolvedAgentId = validateAgentId(this.idFactory(), "importProviderSession");
    this.requireEnabledProvider(input.provider);

    const client = await this.requireAvailableClient({ provider: input.provider });
    if (!client.importSession) {
      throw new Error(`Provider '${input.provider}' does not support importing sessions`);
    }

    const { storedConfig, launchConfig } = await this.prepareSessionConfig(
      {
        provider: input.provider,
        cwd: input.cwd,
      },
      resolvedAgentId,
    );
    const launchContext = await this.#buildLaunchContext(
      resolvedAgentId,
      client,
      storedConfig.cwd,
      undefined,
      storedConfig.openkalsTools,
    );
    const providerLaunchConfig = this.resolveProviderLaunchConfig(launchConfig, launchContext);
    const imported = await client.importSession(
      {
        providerHandleId: input.providerHandleId,
        cwd: input.cwd,
      },
      { config: providerLaunchConfig, storedConfig, launchContext },
    );
    let handedToRegistration = false;
    try {
      const importedConfig = await this.normalizeConfig(
        stripInternalopenKalsMcpServer(imported.config),
      );
      const timelineRows = buildImportedTimelineRows(imported.timeline);
      const initialTitle = resolveImportedAgentTitle(importedConfig, timelineRows);

      handedToRegistration = true;
      const agent = await this.#registerSession(imported.session, importedConfig, resolvedAgentId, {
        origin: "imported",
        recoveryContextComplete: false,
        labels: input.labels,
        workspaceId: input.workspaceId,
        timelineRows,
        timelineNextSeq: timelineRows.length + 1,
        persistence: imported.persistence,
        historyPrimed: true,
        initialTitle,
        publishWhenReady: true,
      });
      for (const event of imported.providerSubagentEvents ?? []) {
        const update = this.providerSubagents.apply(agent.id, event.provider, event.event);
        this.dispatch({ type: "provider_subagent", event: update });
      }
      return agent;
    } finally {
      if (!handedToRegistration) {
        await this.closeUnregisteredSession(imported.session);
      }
    }
  }

  // Hot-reload an active agent session with config overrides. By default the
  // in-memory timeline is preserved (used for voice-mode toggles and similar
  // config swaps). When `rehydrateFromDisk` is set, the timeline is wiped so a
  // new epoch is minted and provider history is re-streamed — this is what the
  // user-facing "Reload agent" action wants when the on-disk session was
  // mutated outside openKals.
  reloadAgentSession(
    agentId: string,
    overrides?: Partial<AgentSessionConfig>,
    options?: { rehydrateFromDisk?: boolean },
  ): Promise<ManagedAgent> {
    this.assertNoSessionHandoff(agentId);
    return this.trackAgentRegistrationOperation(
      this.reloadAgentSessionInternal(agentId, overrides, options),
    );
  }

  private async reloadAgentSessionInternal(
    agentId: string,
    overrides?: Partial<AgentSessionConfig>,
    options?: { rehydrateFromDisk?: boolean },
  ): Promise<ManagedAgent> {
    this.assertAcceptingAgentRegistrations();
    let existing = this.#requireSessionAgent(agentId);
    if (
      existing.config.providerOptions?.factorySessionGoal !== undefined ||
      overrides?.providerOptions?.factorySessionGoal !== undefined ||
      overrides?.providerOptions?.factoryGoalOwner !== undefined
    ) {
      throw new Error("Factory-managed Pi sessions cannot be reloaded without verified recovery");
    }
    if (this.hasInFlightRun(agentId)) {
      await this.cancelAgentRunBefore(agentId, "reload");
      existing = this.#requireSessionAgent(agentId);
    }
    const rehydrateFromDisk = options?.rehydrateFromDisk ?? false;
    const preservedHistoryPrimed = existing.historyPrimed;
    const preservedLastUsage = existing.lastUsage;
    const preservedLastError = existing.lastError;
    const preservedAttention = existing.attention;
    const handle = existing.persistence;
    const provider = handle?.provider ?? existing.provider;
    const client = this.requireClient(provider);
    const refreshConfig = {
      ...existing.config,
      ...overrides,
      provider,
    } as AgentSessionConfig;
    const { storedConfig, launchConfig } = await this.prepareSessionConfig(refreshConfig, agentId);
    const launchContext = await this.#buildLaunchContext(
      agentId,
      client,
      storedConfig.cwd,
      undefined,
      storedConfig.openkalsTools,
    );
    const providerLaunchConfig = this.resolveProviderLaunchConfig(launchConfig, launchContext);

    const session = handle
      ? await client.resumeSession(handle, providerLaunchConfig, launchContext)
      : await client.createSession(providerLaunchConfig, launchContext);
    await this.requireExternalMcpSupport(session, storedConfig);

    let handedToRegistration = false;
    try {
      this.assertAcceptingAgentRegistrations();

      this.cancelRunningProviderSubagents(agentId);
      const { closedAgent: closedExisting, unsubscribeErrors } = this.prepareAgentForClosure(
        existing,
        "agent reloaded",
      );
      const persistErrors: unknown[] = [];
      try {
        await this.persistSnapshot(closedExisting);
      } catch (error) {
        persistErrors.push(error);
      } finally {
        await this.closeReloadedSession(existing.session, agentId);
      }
      this.throwLifecycleFailures(
        [unsubscribeErrors, persistErrors],
        `Failed to reload agent ${agentId}`,
      );

      if (rehydrateFromDisk) {
        // Wipe both durable and in-memory timeline so registerSession mints a
        // new epoch and hydrateTimelineFromProvider re-streams the freshly read
        // provider history into an empty timeline.
        await this.deleteCommittedTimeline(agentId);
        this.timelineStore.delete(agentId);
        for (const event of this.providerSubagents.deleteParent(agentId)) {
          this.dispatch({ type: "provider_subagent", event });
        }
      }

      // Preserve existing labels and timeline during reload.
      handedToRegistration = true;
      return this.#registerSession(session, storedConfig, agentId, {
        origin: existing.origin,
        recoveryContextComplete: existing.recoveryContextComplete,
        labels: existing.labels,
        workspaceId: existing.workspaceId,
        owner: existing.owner,
        createdAt: existing.createdAt,
        updatedAt: existing.updatedAt,
        lastUserMessageAt: existing.lastUserMessageAt,
        historyPrimed: rehydrateFromDisk ? false : preservedHistoryPrimed,
        lastUsage: preservedLastUsage,
        lastError: preservedLastError,
        attention: preservedAttention,
      });
    } finally {
      if (!handedToRegistration) {
        await this.closeUnregisteredSession(session);
      }
    }
  }

  private async closeReloadedSession(session: AgentSession, agentId: string): Promise<void> {
    try {
      const result = await this.waitWithTimeout({
        operation: session.close(),
        timeoutMs: this.rescueTimeouts.reloadSessionCloseMs,
        onLateError: (error) => {
          this.logger.warn(
            { err: error, agentId },
            "Previous session close failed after refresh timeout",
          );
        },
      });

      if (result === "timed_out") {
        this.logger.warn(
          { agentId, timeoutMs: this.rescueTimeouts.reloadSessionCloseMs },
          "Timed out closing previous session during refresh",
        );
      }
    } catch (error) {
      this.logger.warn({ err: error, agentId }, "Failed to close previous session during refresh");
    }
  }

  private async waitWithTimeout(options: TimeoutOptions): Promise<TimeoutResult> {
    let didTimeOut = false;
    let timer: NodeJS.Timeout | null = null;
    const operation = options.operation
      .then((): TimeoutResult => "completed")
      .catch((error) => {
        if (didTimeOut) {
          options.onLateError?.(error);
          return "timed_out" as const;
        }
        throw error;
      });

    try {
      return await Promise.race([
        operation,
        new Promise<TimeoutResult>((resolvePromise) => {
          timer = setTimeout(() => {
            didTimeOut = true;
            resolvePromise("timed_out");
          }, options.timeoutMs);
        }),
      ]);
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  async nativeIntegrationPolicySupport(config: AgentSessionConfig): Promise<boolean> {
    if (!config.nativeIntegrationPolicy) return true;
    const client = await this.requireAvailableClient({ provider: config.provider });
    return (await client.supportsNativeIntegrationPolicy?.(config)) === true;
  }

  async inspectRecoveryGoalSettlement(agentId: string, requestId: string) {
    if (this.recoveryControls.get(agentId)?.control.canceled)
      return { kind: "not_recorded" as const, reason: "ownership_changed" as const };
    if (this.#agents.get(agentId)?.session)
      return { kind: "not_recorded" as const, reason: "runtime_unconfirmed" as const };
    return this.requireRegistry().inspectRecoveryGoalSettlement(agentId, requestId);
  }

  completeRecoveryGoal(
    input: { agentId: string; handoffRequestId: string; fence: string },
    authority?: FactoryWorkAuthority,
  ) {
    const pending = this.recoveryControls.get(input.agentId);
    if (pending) {
      if (
        pending.operation !== "goal_completion" ||
        pending.requestId !== input.handoffRequestId ||
        pending.fence !== input.fence ||
        pending.authority !== authority
      )
        throw Error("Another native goal settlement is pending");
      return pending.result;
    }
    this.assertNoSessionHandoff(input.agentId);
    const state: { canceled: boolean; cleanupConfirmed: boolean; revocation?: Promise<void> } = {
      canceled: false,
      cleanupConfirmed: false,
    };
    const deadlineAt = Date.now() + 45_000;
    const work = Promise.resolve().then(async () => {
      const registry = this.requireRegistry();
      const record = await registry.get(input.agentId);
      if (!record || this.#agents.get(input.agentId)?.session)
        throw Error("Native goal settlement requires a closed owner");
      const history = await registry.inspectRecoveryHandoff(input.agentId, input.handoffRequestId);
      if (history.kind !== "recorded") throw Error("Native goal ownership is not recorded");
      const pluginId = history.receipts.at(-1)!.owner?.pluginId;
      const assertAuthority = () => {
        if (
          state.canceled ||
          Date.now() >= deadlineAt ||
          !this.acceptingAgentRegistrations ||
          this.#agents.get(input.agentId)?.session ||
          (pluginId &&
            (!authority ||
              this.#factoryWorkAuthorityVerifier?.owner(authority) !== `plugin:${pluginId}`))
        )
          throw Error("Native goal settlement authority changed or was stopped");
      };
      assertAuthority();
      const retained = await registry.inspectRetainedRecoveryTurn(
        input.agentId,
        input.handoffRequestId,
      );
      const previous = record.recoveryGoalSettlement as RecoveryGoalSettlementClaim | undefined;
      if (retained.kind === "retained" && previous?.fence === input.fence) return retained;
      const config = buildStoredAgentConfig(record);
      const client = this.requireClient(record.provider);
      if (!client.completeStoppedRecoveryGoal || config.nativeIntegrationPolicy !== "explicit-only")
        throw Error("Native goal settlement is not checked for this provider");
      if (
        !(await client.isAvailable()) ||
        !(await client.supportsNativeIntegrationPolicy?.(config)) ||
        !(await client.recoveryGoalSupport?.(config))?.goal
      )
        throw Error("Native goal settlement is not checked for the installed provider");
      const launchContext = await this.#buildLaunchContext(
        record.id,
        client,
        record.cwd,
        undefined,
        config.openkalsTools,
        false,
      );
      assertAuthority();
      const claim = await registry.claimRecoveryGoalSettlement(
        input.agentId,
        input.handoffRequestId,
        input.fence,
      );
      const admission = async () => {
        assertAuthority();
        await registry.assertRecoveryGoalSettlement(input.agentId, claim);
        assertAuthority();
      };
      if (claim.expected.kind !== "recorded") throw Error("Native goal state is not recorded");
      const completed = await client.completeStoppedRecoveryGoal({
        handle: record.persistence!,
        config,
        expected: claim.expected.goal,
        launchContext,
        admission,
      });
      state.cleanupConfirmed = true;
      if (state.canceled) await state.revocation;
      await registry.finishRecoveryGoalSettlement(input.agentId, claim, completed);
      return registry.inspectRetainedRecoveryTurn(input.agentId, input.handoffRequestId);
    });
    const result = this.trackAgentRegistrationOperation(work)
      .then(async (evidence) => {
        await state.revocation;
        return state.canceled
          ? { kind: "not_recorded" as const, reason: "ownership_changed" as const }
          : evidence;
      })
      .finally(() => {
        if (this.recoveryControls.get(input.agentId)?.control === state)
          this.recoveryControls.delete(input.agentId);
      });
    const entry = {
      operation: "goal_completion" as const,
      requestId: input.handoffRequestId,
      fence: input.fence,
      authority,
      control: state,
      result,
      done: result.then(
        () => undefined,
        () => undefined,
      ),
    };
    this.recoveryControls.set(input.agentId, entry);
    return result;
  }

  async inspectRetainedRecoveryTurn(
    agentId: string,
    requestId: string,
  ): Promise<import("@openkals/protocol/messages").AgentRecoveryRetainedTurnEvidence> {
    if (this.recoveryControls.get(agentId)?.control.canceled)
      return { kind: "not_recorded", reason: "ownership_changed" };
    if (this.#agents.get(agentId)?.session)
      return { kind: "not_recorded", reason: "runtime_unconfirmed" };
    return this.requireRegistry().inspectRetainedRecoveryTurn(agentId, requestId);
  }

  async recoveryGoalSupport(config: AgentSessionConfig) {
    const client = await this.requireAvailableClient({ provider: config.provider });
    return (await client.recoveryGoalSupport?.(config)) ?? { goal: false, tokens: false };
  }

  reconcileRecoveryResult(
    input: { agentId: string; handoffRequestId: string },
    authority?: FactoryWorkAuthority,
  ) {
    const pending = this.recoveryControls.get(input.agentId);
    if (pending) {
      if (
        pending.operation !== "result_reconciliation" ||
        pending.requestId !== input.handoffRequestId ||
        pending.authority !== authority
      )
        throw Error("Another native recovery control is pending");
      return pending.result;
    }
    this.assertNoSessionHandoff(input.agentId);
    const state: { canceled: boolean; cleanupConfirmed: boolean; revocation?: Promise<void> } = {
      canceled: false,
      cleanupConfirmed: false,
    };
    const deadlineAt = Date.now() + 45_000;
    const work = Promise.resolve().then(async () => {
      const registry = this.requireRegistry(),
        record = await registry.get(input.agentId);
      if (!record || this.#agents.get(input.agentId)?.session)
        throw Error("Native result reconciliation requires a closed owner");
      const history = await registry.inspectRecoveryHandoff(input.agentId, input.handoffRequestId);
      if (history.kind !== "recorded") throw Error("Native recovery ownership is not recorded");
      const pluginId = history.receipts.at(-1)!.owner?.pluginId;
      const assertAuthority = () => {
        if (
          state.canceled ||
          Date.now() >= deadlineAt ||
          !this.acceptingAgentRegistrations ||
          this.#agents.get(input.agentId)?.session ||
          (pluginId &&
            (!authority ||
              this.#factoryWorkAuthorityVerifier?.owner(authority) !== `plugin:${pluginId}`))
        )
          throw Error("Native result reconciliation authority changed or was stopped");
      };
      assertAuthority();
      const existing = await registry.inspectRecoveryTurnResult(
        input.agentId,
        input.handoffRequestId,
      );
      if (existing.kind === "recorded")
        return registry.inspectRetainedRecoveryTurn(input.agentId, input.handoffRequestId);
      const candidate = recoveryResultCandidate(record, input.handoffRequestId),
        config = buildStoredAgentConfig(record),
        client = this.requireClient(record.provider);
      if (
        !client.readStoppedRecoveryResult ||
        !(await client.isAvailable()) ||
        !(await client.supportsNativeIntegrationPolicy?.(config))
      )
        throw Error("Native recovery result inspection is not checked for this provider");
      const launchContext = await this.#buildLaunchContext(
        record.id,
        client,
        record.cwd,
        undefined,
        config.openkalsTools,
        false,
      );
      assertAuthority();
      const claim = await registry.claimRecoveryResult(
        input.agentId,
        input.handoffRequestId,
        candidate.fence,
      );
      const admission = async () => {
        assertAuthority();
        await registry.assertRecoveryResult(input.agentId, claim);
        assertAuthority();
      };
      const result = await client.readStoppedRecoveryResult({
        handle: record.persistence!,
        config,
        expected: claim.expected,
        identity: claim.native,
        launchContext,
        admission,
      });
      state.cleanupConfirmed = true;
      if (state.canceled) await state.revocation;
      await registry.finishRecoveryResult(input.agentId, claim, result);
      return registry.inspectRetainedRecoveryTurn(input.agentId, input.handoffRequestId);
    });
    const result = this.trackAgentRegistrationOperation(work)
      .then(async (evidence) => {
        await state.revocation;
        return state.canceled
          ? { kind: "not_recorded" as const, reason: "ownership_changed" as const }
          : evidence;
      })
      .finally(() => {
        if (this.recoveryControls.get(input.agentId)?.control === state)
          this.recoveryControls.delete(input.agentId);
      });
    this.recoveryControls.set(input.agentId, {
      operation: "result_reconciliation",
      requestId: input.handoffRequestId,
      fence: input.handoffRequestId,
      authority,
      control: state,
      result,
      done: result.then(
        () => undefined,
        () => undefined,
      ),
    });
    return result;
  }

  /** Trusted run-owner primitive. Catalog selection and permission translation happen before this call. */
  handoffAgentSession(input: AgentSessionHandoffInput): Promise<QuotaReplacementResult> {
    this.assertNoSessionHandoff(input.agentId);
    if (input.reservation) {
      if (!this.getReservedQuotaSource(input.agentId, input.reservation))
        return Promise.resolve({ kind: "changed" });
      this.releaseQuotaRecovery(input.agentId, input.reservation);
    }
    const source = this.#requireSessionAgent(input.agentId);
    const managedPiSource = this.assertSessionHandoffSource(input, source);
    if (
      source.session !== input.expectedSession ||
      source.updatedAt.getTime() !== input.expectedUpdatedAt ||
      this.hasInFlightRun(source.id)
    )
      return Promise.resolve({ kind: "changed" });
    if (
      (source.labels["openkals.factory.id"] && !this.hasRunOwnerRecoveryAuthority(input, source)) ||
      (source.labels["openkals.coworker.run-id"] &&
        !this.hasRunOwnerRecoveryAuthority(input, source))
    )
      throw new Error("The owning run must authorize its model handoff through its scheduling API");
    if (
      !this.registry ||
      !this.durableTimelineStore ||
      !source.historyPrimed ||
      !source.persistence ||
      source.internal
    )
      throw new Error(
        "A session handoff requires durable, complete chat history and a recorded source session",
      );
    this.assertSessionHandoffTarget(input, source);
    const state: SessionHandoffState = {
      source,
      canceled: input.signal.aborted,
      cleanupConfirmed: false,
      turnAdmitted: false,
      turnAcknowledged: false,
      nativeGoal: Boolean(input.recoveryGoal?.()),
      managedPiSource,
      sourceStoppedAcknowledged: false,
      done: Promise.resolve(),
      reservation: input.reservation,
    };
    this.sessionHandoffs.set(source.id, state);
    const result = this.trackAgentRegistrationOperation(this.performSessionHandoff(input, state));
    state.done = result
      .then(
        () => undefined,
        () => undefined,
      )
      .then(() => {
        if (this.sessionHandoffs.get(source.id) === state) this.sessionHandoffs.delete(source.id);
        if (this.inFlightAgentCloses.get(source.id) === state.done)
          this.inFlightAgentCloses.delete(source.id);
        return undefined;
      });
    this.inFlightAgentCloses.set(source.id, state.done);
    return result;
  }

  private assertSessionHandoffSource(
    input: AgentSessionHandoffInput,
    source: ActiveManagedAgent,
  ): ManagedPiHandoffSource | null {
    const managed =
      this.#factoryGoalOwnership.has(source.id) ||
      source.config.providerOptions?.factorySessionGoal !== undefined;
    if (!managed) {
      this.#assertGenericWorkAllowed(source);
      return null;
    }
    const recovery = input.recoveryGoal?.();
    if (
      !input.factorySourceRecovery ||
      !input.runOwner ||
      !input.sourceStopped ||
      !this.hasRunOwnerRecoveryAuthority(input, source) ||
      !source.session.prepareFactoryRecoveryStop ||
      !recovery ||
      input.recoveryGoalObservation?.kind !== "recorded"
    )
      throw new Error(
        "Factory-managed goal recovery requires its live journal owner and native stop controls",
      );
    this.#requireFactoryWorkOwner(source, input.runOwner.authority);
    this.cancelReservedQuotaRecovery(source.id);
    const goal = PiFactorySessionGoalSchema.parse(
      source.config.providerOptions?.factorySessionGoal,
    );
    if (
      recovery.objective !== goal.objective ||
      input.recoveryGoalObservation.goal.sessionId !== source.session.id
    )
      throw new Error("Factory-managed recovery must retain its original goal");
    const planned = planNativeGoalRecovery(
      input.recoveryGoalObservation,
      { id: recovery.id, revision: recovery.revision },
      { goal: true, tokens: true },
    );
    if (
      planned.kind !== "ready" ||
      JSON.stringify(NativeGoalRecoveryPlanSchema.parse(planned.plan)) !==
        JSON.stringify(NativeGoalRecoveryPlanSchema.parse(recovery))
    )
      throw new Error("Factory-managed recovery requires matching recorded goal totals");
    return {
      plan: NativeGoalRecoveryPlanSchema.parse(recovery),
      observation: structuredClone(input.recoveryGoalObservation),
    };
  }

  private async prepareFactorySourceHandoff(
    input: AgentSessionHandoffInput,
    state: SessionHandoffState,
  ): Promise<(() => Promise<void>) | undefined> {
    if (!state.managedPiSource) return undefined;
    const source = state.source,
      owner = input.runOwner!,
      bridge = input.factorySourceRecovery!;
    const assertCurrent = () => {
      if (!this.isSessionHandoffCurrent(input, state))
        throw new Error("Factory recovery owner changed");
      this.#requireFactoryWorkOwner(source, owner.authority);
    };
    assertCurrent();
    const control = await bridge.prepare();
    assertCurrent();
    if (!control || control.recoveryRevision !== state.managedPiSource.observation.revision)
      throw new Error("Factory journal did not admit source retirement");
    const native = await source.session.getFactorySessionGoal!(
      this.#factorySessionTokens.get(source.id),
      assertCurrent,
    );
    if (
      native.goalId !== control.goalId ||
      native.generation !== control.generation ||
      native.sessionId !== control.sessionId ||
      native.revision !== control.expectedRevision ||
      native.status !== "active" ||
      source.session.getRecoveryGoalRevision?.() !== control.recoveryRevision
    )
      throw new Error("Factory journal recovery no longer matches its native source");
    await this.assertSessionHandoffOwner(input);
    assertCurrent();
    state.managedPiSource.control = control;
    return async () => {
      assertCurrent();
      const paused = await source.session.prepareFactoryRecoveryStop!(
        control,
        this.#factorySessionTokens.get(source.id)!,
        assertCurrent,
      );
      this.#validateFactoryGoalState(
        source,
        this.#requireFactoryWorkOwner(source, owner.authority),
        paused,
      );
      await bridge.paused(paused);
      assertCurrent();
    };
  }

  private assertNoSessionHandoff(agentId: string): void {
    if (this.recoveryControls.has(agentId)) throw Error("Native goal settlement is pending");
    const state = this.sessionHandoffs.get(agentId);
    if (!state) return;
    state.canceled = true;
    throw new Error(
      "Model recovery was interrupted by this request. Retry after the current runtime stops.",
    );
  }

  private assertSessionHandoffTarget(
    input: AgentSessionHandoffInput,
    source: ActiveManagedAgent,
  ): void {
    if (!input.context.trim() || input.context.length > 65_536)
      throw new Error("Session handoff context must be present and bounded");
    if (source.config.openkalsTools === "none" && input.openkalsTools !== "none")
      throw new Error("A model handoff cannot expand the source's internal-tool grant");
    if (
      requiresExplicitNativeIntegrations(source.config) &&
      input.target.nativeIntegrationPolicy !== "explicit-only"
    )
      throw new Error("A model handoff cannot expand native integration discovery");
    const options = input.target.providerOptions;
    if (
      options?.factorySessionGoal !== undefined ||
      options?.factoryGoalOwner !== undefined ||
      options?.factorySessionAttempt !== undefined
    )
      throw new Error("A session handoff cannot create Factory-managed goals");
  }

  private async performSessionHandoff(
    input: AgentSessionHandoffInput,
    state: SessionHandoffState,
  ): Promise<QuotaReplacementResult> {
    const source = state.source;
    let replacement: AgentSession | null = null;
    let closeAttempted = false;
    let creationAttempted = false;
    const isCurrent = () => this.isSessionHandoffCurrent(input, state);
    const assertCurrent = () => {
      if (!isCurrent()) throw new Error("Session handoff admission changed");
    };
    const abort = () => {
      state.canceled = true;
      if (state.turnAdmitted)
        void this.cancelAgentRun(source.id).catch((error) =>
          this.logger.warn(
            { err: error, agentId: source.id },
            "Quota continuation cancellation failed",
          ),
        );
    };
    input.signal.addEventListener("abort", abort, { once: true });
    try {
      if (!isCurrent()) return { kind: "changed" };
      state.controlRevision = await this.requireRegistry().recoveryControlRevision(source.id);
      if (!isCurrent()) return { kind: "changed" };
      const { storedConfig, launchConfig } = await this.prepareSessionConfig(
        {
          ...source.config,
          provider: input.target.provider,
          model: input.target.model,
          modeId: input.target.modeId,
          thinkingOptionId: input.target.thinkingOptionId,
          featureValues: input.target.featureValues,
          providerOptions: input.target.providerOptions,
          nativeIntegrationPolicy:
            input.target.nativeIntegrationPolicy ?? source.config.nativeIntegrationPolicy,
          openkalsTools: input.openkalsTools,
        },
        source.id,
      );
      this.requireEnabledProvider(storedConfig.provider);
      const client = await this.requireAvailableClient({ provider: storedConfig.provider });
      await this.assertHandoffGoalFormat({
        nativeGoal: state.nativeGoal,
        outputSchema: input.outputSchema,
        client,
        config: storedConfig,
      });
      if (!(await this.nativeIntegrationPolicySupport(storedConfig)))
        throw new Error("Replacement native integration isolation is not checked");
      await this.durableTimelineBuffer?.flush(source.id);
      if (!this.sessionHandoffSourceIsCurrent(input, state)) return { kind: "changed" };
      const prepareStop = await this.prepareFactorySourceHandoff(input, state);
      if (!this.sessionHandoffSourceIsCurrent(input, state)) return { kind: "changed" };
      await this.closeAgentRuntime(source.id, {
        sessionHandoff: true,
        prepareStop,
        admit: () => {
          if (!this.sessionHandoffSourceIsCurrent(input, state))
            throw new Error("Session handoff source changed before shutdown");
          closeAttempted = true;
        },
      });
      if (!this.isSessionCleanupConfirmed(source.session)) return { kind: "unconfirmed" };
      // MCP-created workers are separate daemon runtimes. Closing the native
      // parent cannot acknowledge their shutdown; retain the recovery fence
      // until the existing ownership cascade has closed or detached them.
      await this.cascadeArchiveChildren(source.id);
      state.cleanupConfirmed = true;
      await this.persistStoppedHandoffSource(source);
      state.sourceStoppedAcknowledged = true;
      if (!isCurrent()) return { kind: "changed" };
      await input.sourceStopped?.(source.session.describePersistence());
      if (!isCurrent()) return { kind: "changed" };
      this.assertFactorySourceFinalUsage(input, state);
      const grant = await input.admit();
      if (!grant || !isCurrent()) return { kind: "changed" };
      if (!(await this.claimSessionHandoffCreation(input, state))) return { kind: "changed" };
      assertCurrent();
      const context = await this.#buildLaunchContext(
        source.id,
        client,
        source.cwd,
        undefined,
        input.openkalsTools,
      );
      assertCurrent();
      await this.assertSessionHandoffOwner(input);
      assertCurrent();
      creationAttempted = true;
      state.cleanupConfirmed = false;
      if (state.managedPiSource) {
        this.#factoryGoalOwnership.delete(source.id);
        this.#factorySessionTokens.delete(source.id);
      }
      // Goal activation can schedule native work before the continuation turn.
      // Supply the attributed context at creation without changing the saved role.
      const goalLaunchConfig = state.nativeGoal
        ? {
            ...launchConfig,
            systemPrompt: [launchConfig.systemPrompt, input.context].filter(Boolean).join("\n\n"),
          }
        : launchConfig;
      replacement = await client.createSession(
        this.resolveProviderLaunchConfig(goalLaunchConfig, context),
        context,
      );
      state.replacement = replacement;
      assertCurrent();
      await this.requireExternalMcpSupport(replacement, storedConfig);
      assertCurrent();
      await this.#registerSession(replacement, storedConfig, source.id, {
        origin: source.origin,
        recoveryContextComplete: source.recoveryContextComplete,
        labels: { ...source.labels, ...input.recoveryLabels },
        workspaceId: source.workspaceId,
        owner: source.owner,
        createdAt: source.createdAt,
        lastUserMessageAt: source.lastUserMessageAt,
        historyPrimed: true,
        lastUsage: source.lastUsage,
        creationAdmission: assertCurrent,
      });
      assertCurrent();
      await this.assertSessionHandoffOwner(input);
      assertCurrent();
      await this.restoreHandoffGoal(input, state, replacement, grant.requestId, assertCurrent);
      await this.startSessionHandoffTurn({ input, state, grant });
      return { kind: "started", agentId: source.id };
    } catch (error) {
      this.logger.warn({ err: error, agentId: source.id }, "Session handoff did not complete");
      return await this.finishFailedSessionHandoff(
        input,
        state,
        replacement,
        creationAttempted,
        closeAttempted,
      );
    } finally {
      input.signal.removeEventListener("abort", abort);
    }
  }

  private async assertHandoffGoalFormat(input: {
    nativeGoal: boolean;
    outputSchema?: unknown;
    client: AgentClient;
    config: AgentSessionConfig;
  }): Promise<void> {
    if (
      input.nativeGoal &&
      input.outputSchema !== undefined &&
      (await input.client.recoveryGoalSupport?.(input.config))?.activationStartsTurn
    )
      throw new Error("Native goal continuation output-format enforcement is not checked");
  }

  private async restoreHandoffGoal(
    input: AgentSessionHandoffInput,
    state: SessionHandoffState,
    replacement: AgentSession,
    requestId: string,
    assertCurrent: () => void,
  ): Promise<void> {
    const recoveryGoal = input.recoveryGoal?.();
    if (!recoveryGoal) return;
    if (!replacement.restoreRecoveryGoal)
      throw new Error("Replacement native goal enforcement is not checked");
    await replacement.restoreRecoveryGoal(
      {
        plan: recoveryGoal,
        requestId,
        factory: Boolean(input.runOwner && state.source.labels["openkals.factory.id"]),
        continuation: { prompt: formatSystemNotificationPrompt(input.context) },
      },
      async () => {
        assertCurrent();
        await this.assertSessionHandoffOwner(input);
        assertCurrent();
      },
    );
    assertCurrent();
    await this.assertSessionHandoffOwner(input);
    assertCurrent();
  }

  private assertFactorySourceFinalUsage(
    input: AgentSessionHandoffInput,
    state: SessionHandoffState,
  ): void {
    const snapshot = state.managedPiSource;
    if (!snapshot) return;
    const settled = settleNativeGoalRecovery(
      snapshot.observation,
      snapshot.plan,
      state.source.session.describePersistence()?.metadata?.recoveryGoalStopReceipt,
    );
    if (
      settled.kind !== "ready" ||
      JSON.stringify(NativeGoalRecoveryPlanSchema.parse(settled.plan)) !==
        JSON.stringify(NativeGoalRecoveryPlanSchema.parse(input.recoveryGoal?.()))
    )
      throw new Error("Final Factory Pi goal totals were not retained before target admission");
  }

  private async finishFailedSessionHandoff(
    input: AgentSessionHandoffInput,
    state: SessionHandoffState,
    replacement: AgentSession | null,
    creationAttempted: boolean,
    closeAttempted: boolean,
  ): Promise<QuotaReplacementResult> {
    // A trusted quota failure may already have reserved this newly registered
    // runtime. Keep its identity for the next stop/admission operation.
    if (replacement && this.hasSuccessorQuotaRecovery(input, state, replacement))
      return { kind: "changed" };
    if (replacement) await this.cleanupSessionHandoff(state, replacement);
    else if (!creationAttempted && state.cleanupConfirmed)
      await this.persistStoppedHandoffSource(state.source);
    if (closeAttempted && !state.cleanupConfirmed)
      await this.requireRegistry().markRuntimeCleanupUnconfirmed({
        agentId: state.source.id,
        message: "Model handoff cleanup is unconfirmed.",
        sessionHandoff: true,
      });
    if (state.turnAdmitted && !state.turnAcknowledged) return { kind: "unconfirmed" };
    if (state.cleanupConfirmed) return { kind: "changed" };
    return { kind: closeAttempted || creationAttempted ? "unconfirmed" : "changed" };
  }

  private hasSuccessorQuotaRecovery(
    input: AgentSessionHandoffInput,
    state: SessionHandoffState,
    replacement: AgentSession,
  ): boolean {
    const current = this.#agents.get(state.source.id);
    const reservation = this.quotaRecoveryReservations.get(state.source.id);
    return (
      this.isSessionHandoffCurrent(input, state) &&
      state.turnAdmitted &&
      current?.session === replacement &&
      current.lifecycle === "error" &&
      current.activeForegroundTurnId === null &&
      reservation?.session === replacement
    );
  }

  private async assertSessionHandoffOwner(input: AgentSessionHandoffInput): Promise<void> {
    if (input.verifyOwner && !(await input.verifyOwner()))
      throw new Error("Factory Stop or newer activity invalidated native startup");
  }

  private isSessionHandoffCurrent(
    input: AgentSessionHandoffInput,
    state: SessionHandoffState,
  ): boolean {
    return (
      !state.canceled &&
      !input.signal.aborted &&
      (input.deadlineAt === undefined || Date.now() < input.deadlineAt) &&
      this.acceptingAgentRegistrations &&
      (!input.runOwner || this.hasRunOwnerRecoveryAuthority(input, state.source))
    );
  }

  private hasRunOwnerRecoveryAuthority(
    input: AgentSessionHandoffInput,
    source: ManagedAgent,
  ): boolean {
    const owner = input.runOwner;
    if (!owner) return false;
    if (source.labels["openkals.recovery.scope"] === "factory") {
      return (
        source.labels["openkals.recovery.owner-id"] === owner.ownerId &&
        source.labels["openkals.recovery.plugin-id"] === owner.pluginId &&
        Boolean(
          source.labels["openkals.factory.id"] && source.labels["openkals.factory.station"],
        ) &&
        this.#factoryWorkAuthorityVerifier?.owner(owner.authority) === `plugin:${owner.pluginId}`
      );
    }
    if (source.labels["openkals.coworker.run-id"] !== owner.ownerId) return false;
    // COMPAT(coworkerRecoveryOwner): before v2.6.25 only the bundled Factory created CoWorkers; remove after 2027-05-18.
    const pluginId = source.labels["openkals.coworker.plugin-id"] ?? "software-factory";
    return (
      owner.pluginId === pluginId &&
      this.#factoryWorkAuthorityVerifier?.owner(owner.authority) === `plugin:${pluginId}`
    );
  }

  private sessionHandoffSourceIsCurrent(
    input: AgentSessionHandoffInput,
    state: SessionHandoffState,
  ): boolean {
    return (
      this.isSessionHandoffCurrent(input, state) &&
      this.#agents.get(state.source.id) === state.source &&
      state.source.updatedAt.getTime() === input.expectedUpdatedAt
    );
  }

  private isSessionCleanupConfirmed(session: AgentSession): boolean {
    return session.describePersistence()?.metadata?.runtimeCleanupUnconfirmed !== true;
  }

  private async claimSessionHandoffCreation(
    input: AgentSessionHandoffInput,
    state: SessionHandoffState,
  ): Promise<boolean> {
    const record = await this.requireRegistry().get(state.source.id);
    if (!record || record.archivedAt || !this.isSessionHandoffCurrent(input, state)) return false;
    // Lost native creation acknowledgement must not resume the old session beside an unknown replacement.
    await this.requireRegistry().markRuntimeCleanupUnconfirmed({
      agentId: state.source.id,
      message: "Model handoff creation is unconfirmed.",
      sessionHandoff: true,
    });
    if (this.isSessionHandoffCurrent(input, state)) return true;
    await this.persistStoppedHandoffSource(state.source);
    return false;
  }

  private async startSessionHandoffTurn({
    input,
    state,
    grant,
  }: SessionHandoffTurn): Promise<void> {
    const requestId = grant.requestId;
    // Pending-run admission is synchronous. Normal Stop can interrupt the new native start immediately.
    this.sessionHandoffs.delete(state.source.id);
    if (this.inFlightAgentCloses.get(state.source.id) === state.done)
      this.inFlightAgentCloses.delete(state.source.id);
    const stream = this.#streamAgentInternal(
      state.source.id,
      formatSystemNotificationPrompt(input.context),
      {
        clientMessageId: requestId,
        messageAuthor: { kind: "system", label: "Healer" },
        ...(input.outputSchema ? { outputSchema: input.outputSchema } : {}),
      },
      { handoff: true },
    );
    state.turnAdmitted = true;
    const first = await stream.next();
    if (first.done || first.value.type !== "turn_started")
      throw new Error("Native continuation start was not acknowledged");
    state.turnAcknowledged = true;
    const terminal = collectRecoveryTurnResult(stream, input.target.provider, first.value.turnId);
    const sealed = this.sealSessionHandoffStartup({
      input,
      state,
      grant,
      turnId: first.value.turnId,
    });
    void Promise.all([terminal, sealed])
      .then(async ([result, receipt]) => {
        if (!result || !receipt) return undefined;
        const { observedAt, ...terminalResult } = result;
        await this.requireRegistry().saveRecoveryTurnResult(
          {
            version: 1,
            agentId: receipt.agentId,
            requestId: receipt.requestId,
            nativeProvider: receipt.target.nativeProvider,
            nativeSessionId: receipt.target.nativeSessionId,
            ...terminalResult,
          },
          observedAt,
        );
        return undefined;
      })
      .catch((error) =>
        this.logger.warn(
          { err: error, agentId: state.source.id },
          "Recovery terminal result was not recorded",
        ),
      );
    await sealed;
  }

  private async sealSessionHandoffStartup({
    input,
    state,
    grant,
    turnId,
  }: SessionHandoffTurn & { turnId: string | undefined }) {
    const current = this.#agents.get(state.source.id);
    const handle = state.replacement?.describePersistence();
    if (current && current.session === state.replacement && handle) {
      current.persistence = attachPersistenceCwd(handle, current.cwd);
      await this.persistSnapshot(current);
    }
    if (!state.sourceStoppedAcknowledged || !handle || !turnId)
      throw new Error("Native continuation startup identity was not recorded");
    const receipt = captureRecoveryHandoffReceipt({
      request: input,
      source: state.source,
      target: handle,
      turnId,
      grant,
      control: state.managedPiSource?.control,
    });
    if (
      !(await this.requireRegistry().confirmSessionHandoff(
        state.source.id,
        handle,
        receipt,
        state.controlRevision,
      ))
    )
      throw new Error("Native continuation startup identity was not recorded");
    return receipt;
  }

  private async persistStoppedHandoffSource(source: ActiveManagedAgent): Promise<void> {
    const handle = source.session.describePersistence() ?? source.persistence;
    await this.persistSnapshot({
      ...source,
      lifecycle: "closed",
      session: null,
      activeForegroundTurnId: null,
      persistence: handle ? attachPersistenceCwd(handle, source.cwd) : null,
    });
    if (handle && !(await this.requireRegistry().confirmSessionHandoff(source.id, handle)))
      throw new Error("Stopped handoff identity changed before acknowledgement");
    // Owner admission reads the retained source while no live agent is registered.
    // Expose the acknowledged handle only after its durable shutdown receipt;
    // otherwise it still sees our temporary cleanup hold and rejects recovery.
    source.persistence = handle ? attachPersistenceCwd(handle, source.cwd) : null;
  }

  private async cleanupSessionHandoff(
    state: SessionHandoffState,
    replacement: AgentSession,
  ): Promise<void> {
    try {
      if (this.#agents.get(state.source.id)?.session === replacement)
        await this.closeAgentRuntime(state.source.id);
      else await replacement.close();
      state.cleanupConfirmed = this.isSessionCleanupConfirmed(replacement);
      if (state.cleanupConfirmed && !this.#agents.has(state.source.id)) {
        const current = await this.requireRegistry().get(state.source.id);
        if (current?.provider === state.source.provider && !state.nativeGoal && !state.turnAdmitted)
          await this.persistStoppedHandoffSource(state.source);
      }
      if (state.cleanupConfirmed && !state.nativeGoal && !state.turnAdmitted) {
        const handle = replacement.describePersistence();
        if (handle) await this.requireRegistry().confirmSessionHandoff(state.source.id, handle);
      }
    } catch (error) {
      state.cleanupConfirmed = false;
      this.logger.warn(
        { err: error, agentId: state.source.id },
        "Session handoff cleanup unconfirmed",
      );
    }
  }

  closeAgent(agentId: string): Promise<void> {
    this.cancelReservedQuotaRecovery(agentId);
    const handoff = this.sessionHandoffs.get(agentId);
    if (handoff) {
      handoff.canceled = true;
      return handoff.done.then(() => {
        if (this.#agents.has(agentId)) return this.closeAgent(agentId);
        if (!handoff.cleanupConfirmed) throw new Error("Model handoff cleanup is unconfirmed");
        return undefined;
      });
    }
    const existing = this.inFlightAgentCloses.get(agentId);
    if (existing) {
      return existing;
    }

    const agent = this.#requireAgent(agentId);
    if (this.acceptingAgentRegistrations) this.#assertGenericWorkAllowed(agent);

    const close = this.closeAgentRuntime(agentId);
    this.inFlightAgentCloses.set(agentId, close);
    const clearClose = () => {
      if (this.inFlightAgentCloses.get(agentId) === close) {
        this.inFlightAgentCloses.delete(agentId);
      }
    };
    void close.then(clearClose, clearClose);
    return close;
  }

  /** Retire only the observed request; a newer prompt or live turn wins admission. */
  retireAgentRuntime(input: AgentRuntimeRetirementInput): Promise<AgentRuntimeRetirementResult> {
    const source = this.#agents.get(input.agentId);
    if (!source?.session || this.inFlightAgentCloses.has(input.agentId))
      return Promise.resolve({ kind: "changed" });
    if (!this.registry) return Promise.resolve({ kind: "unconfirmed" });
    const expectedSession = source.session;
    const expectedSelection = this.modelSelections.get(source)?.revision ?? 0;
    const selectionMatches = (current: ActiveManagedAgent) => {
      const selection = this.modelSelections.get(current);
      return (selection?.revision ?? 0) === expectedSelection && !selection?.pending;
    };
    const changed = new Error("Runtime retirement ownership changed");
    const admit = () => {
      const current = this.#agents.get(input.agentId);
      const latestRequest = this.getTimeline(input.agentId).findLast(
        (item) => item.type === "user_message",
      );
      if (
        current !== source ||
        current.session !== expectedSession ||
        !selectionMatches(current) ||
        current.provider !== input.expectedProvider ||
        (current.runtimeInfo?.model ?? current.config.model) !== input.expectedModel ||
        !current.persistence ||
        current.internal ||
        current.activeForegroundTurnId ||
        this.hasInFlightRun(current.id) ||
        current.pendingPermissions.size > 0 ||
        (current.lifecycle !== "idle" && current.lifecycle !== "error") ||
        latestRequest?.type !== "user_message" ||
        (latestRequest.clientMessageId ?? latestRequest.messageId) !== input.expectedMessageId
      )
        throw changed;
    };
    try {
      admit();
    } catch {
      return Promise.resolve({ kind: "changed" });
    }
    this.#assertGenericWorkAllowed(source);
    const work = this.#runLifecycleMutation(input.agentId, async () => {
      try {
        await this.durableTimelineBuffer?.flush(input.agentId);
        await this.closeAgentRuntime(input.agentId, { admit });
        const record = await this.requireRegistry().get(input.agentId);
        if (
          !record?.persistence ||
          record.lastStatus !== "closed" ||
          record.persistence.metadata?.runtimeCleanupUnconfirmed === true ||
          record.persistence.metadata?.factoryNativeGoalUnsettled === true
        )
          return { kind: "unconfirmed" } as const;
        const { archivedAt } = await this.markRecordArchived(record);
        try {
          await this.cascadeArchiveChildren(input.agentId);
        } catch (error) {
          await this.requireRegistry().markRuntimeCleanupUnconfirmed({
            agentId: input.agentId,
            message: "Delegated agent shutdown is unconfirmed.",
          });
          throw error;
        }
        this.discardRetainedAgentState(input.agentId);
        return { kind: "retired", archivedAt } as const;
      } catch (error) {
        if (error === changed) return { kind: "changed" } as const;
        this.logger.warn({ err: error, agentId: input.agentId }, "Runtime retirement unconfirmed");
        return { kind: "unconfirmed" } as const;
      }
    });
    const closing = work.then(() => undefined);
    this.inFlightAgentCloses.set(input.agentId, closing);
    void closing.finally(() => {
      if (this.inFlightAgentCloses.get(input.agentId) === closing)
        this.inFlightAgentCloses.delete(input.agentId);
    });
    return work;
  }

  private async sealClosedRecoveryOwner(
    closed: ManagedAgentClosed,
    sessionHandoff: boolean | undefined,
    errors: readonly unknown[][],
  ): Promise<unknown[]> {
    if (sessionHandoff || !closed.persistence || errors.some((group) => group.length)) return [];
    try {
      await this.registry?.confirmRecoveryOwnerStopped(closed.id, closed.persistence);
      return [];
    } catch (error) {
      return [error];
    }
  }

  private assertRecoveryStartCurrent(
    agent: ActiveManagedAgent,
    pending: import("./agent-run-state.js").PendingForegroundRun,
    epoch: object | undefined,
  ): void {
    if (
      this.recoveryControlEpochs.get(agent.id) !== epoch ||
      this.#agents.get(agent.id) !== agent ||
      this.#runs.getPendingRun(agent.id) !== pending
    )
      throw new Error("The request was superseded before provider startup");
  }

  private startupOutcomeIsCurrent(
    agent: ActiveManagedAgent,
    pending: import("./agent-run-state.js").PendingForegroundRun,
    epoch: object | undefined,
  ): boolean {
    return (
      this.#agents.get(agent.id) === agent &&
      this.#runs.getPendingRun(agent.id) === pending &&
      (pending.nativeStartup !== "admission" || this.recoveryControlEpochs.get(agent.id) === epoch)
    );
  }

  private async rejectNativeStartup(
    input: FailedStartRequest & {
      pending: import("./agent-run-state.js").PendingForegroundRun;
      epoch: object | undefined;
      error: unknown;
    },
  ): Promise<never> {
    const { agent, pending, error } = input;
    // Preserve authored intent, but a retired runtime cannot publish failure state.
    this.recordFailedStartRequest(input);
    if (this.startupOutcomeIsCurrent(agent, pending, input.epoch)) {
      agent.pendingReplacement = false;
      const message =
        error instanceof Error && error.message.trim() ? error.message : "Failed to start turn";
      await this.handleStreamEvent(agent, {
        type: "turn_failed",
        provider: agent.provider,
        error: message,
      });
      this.finalizeForegroundTurn(agent);
    }
    this.#runs.settleForegroundRun(agent.id, pending.token);
    throw error;
  }

  private async closeAgentRuntime(
    agentId: string,
    retirement?: { admit(): void; sessionHandoff?: true; prepareStop?: () => Promise<void> },
  ): Promise<void> {
    const agent = this.#requireAgent(agentId);
    const sessionHandoff = retirement?.sessionHandoff;
    this.logger.trace(
      {
        agentId,
        provider: agent.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId: agent.activeForegroundTurnId ?? undefined,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
        pendingPermissions: agent.pendingPermissions.size,
      },
      "agent.manager.close.start",
    );
    await this.drainSessionEvents(agentId);
    retirement?.admit();
    const verifiedIdleCandidate = this.#isIdleFactoryPiSession(agent);
    const terminalFactoryReceipts =
      !agent.activeForegroundTurnId && !this.#runs.hasRun(agentId)
        ? [...(this.#factoryWorkDispatches.get(agentId)?.values() ?? [])].flatMap((evidence) =>
            evidence.receipt ? [evidence.receipt] : [],
          )
        : [];
    this.cancelRunningProviderSubagents(agentId);
    const cleanupHold = this.holdRuntimeCleanup(agent, retirement !== undefined, sessionHandoff);
    const { closedAgent, unsubscribeErrors } = this.prepareAgentForClosure(agent, "agent closed");
    const persistErrors: unknown[] = [];
    if (cleanupHold) {
      try {
        await this.persistSnapshot(closedAgent);
      } catch (error) {
        // Still attempt Stop; a storage failure cannot leave the worker running
        // merely to preserve the ordering receipt. The caller receives the failure.
        persistErrors.push(error);
      }
    }
    const closeErrors = await this.closePreparedRuntime({
      agent,
      prepareStop: retirement?.prepareStop,
      mayPrepare: persistErrors.length === 0,
    });
    try {
      // A terminal event can settle the run before its result finishes writing.
      // Retain that result even if provider cleanup fails; active work stays fenced.
      await Promise.all(terminalFactoryReceipts);
    } catch (error) {
      closeErrors.push(error);
    }
    try {
      // Teardown can discover an unconfirmed writer after the closed projection
      // was prepared. Retain those provider facts even when close rejects.
      this.captureClosedRuntimePersistence(agent, closedAgent, {
        cleanupHold,
        closeConfirmed: closeErrors.length === 0,
        idleCloseVerified:
          verifiedIdleCandidate && closeErrors.length === 0 && unsubscribeErrors.length === 0,
        sessionHandoff,
      });
    } catch (error) {
      closeErrors.push(error);
    }

    try {
      await this.persistSnapshot(closedAgent);
    } catch (error) {
      persistErrors.push(error);
    }
    persistErrors.push(
      ...(await this.sealClosedRecoveryOwner(closedAgent, sessionHandoff, [
        unsubscribeErrors,
        closeErrors,
        persistErrors,
      ])),
    );
    this.emitClosedAgent(closedAgent, { persist: false });
    this.logger.trace(
      {
        agentId,
        provider: closedAgent.provider,
        sessionId: closedAgent.persistence?.sessionId ?? undefined,
      },
      "agent.manager.close.complete",
    );

    this.throwLifecycleFailures(
      [unsubscribeErrors, closeErrors, persistErrors],
      `Failed to close agent ${agentId}`,
    );
  }

  private holdRuntimeCleanup(
    agent: LiveManagedAgent,
    force: boolean,
    sessionHandoff?: true,
  ): AgentPersistenceHandle | null {
    const original = agent.persistence;
    const factoryOwned = Object.keys(agent.labels).some(
      (key) => key.startsWith("openkals.factory.") || key.startsWith("factory."),
    );
    const goalOwned = agent.session.hasUnsettledGoalWork?.() === true;
    if (!original || (!force && !factoryOwned && !goalOwned)) return null;
    // Interrupting a foreground turn does not retire an autonomous goal or its
    // tools. Survive a crash while close is pending, before exposing a fresh writer.
    agent.persistence = {
      ...original,
      metadata: {
        ...original.metadata,
        runtimeCleanupUnconfirmed: true,
        ...(sessionHandoff ? { runtimeSessionHandoffUnconfirmed: true } : {}),
      },
    };
    return original;
  }

  private async closePreparedRuntime(input: {
    agent: LiveManagedAgent;
    prepareStop?: () => Promise<void>;
    mayPrepare: boolean;
  }): Promise<unknown[]> {
    const errors: unknown[] = [];
    try {
      if (input.mayPrepare) await input.prepareStop?.();
    } catch (error) {
      errors.push(error);
    }
    // A lost pause/journal ACK still requires physical shutdown and a durable uncertainty fence.
    try {
      await input.agent.session.close(this.#factorySessionTokens.get(input.agent.id));
    } catch (error) {
      errors.push(error);
    }
    return errors;
  }

  private captureClosedRuntimePersistence(
    agent: LiveManagedAgent,
    closed: ManagedAgentClosed,
    options: {
      cleanupHold: AgentPersistenceHandle | null;
      closeConfirmed: boolean;
      idleCloseVerified: boolean;
      sessionHandoff?: true;
    },
  ): void {
    const handle = agent.session.describePersistence();
    if (handle) {
      const observed =
        options.cleanupHold && (!options.closeConfirmed || options.sessionHandoff)
          ? {
              ...handle,
              metadata: {
                ...handle.metadata,
                runtimeCleanupUnconfirmed: true,
                ...(options.sessionHandoff ? { runtimeSessionHandoffUnconfirmed: true } : {}),
              },
            }
          : handle;
      closed.persistence = attachPersistenceCwd(
        withFactoryPiIdleCloseReceipt(observed, options.idleCloseVerified),
        agent.cwd,
      );
    } else if (options.cleanupHold && options.closeConfirmed && !options.sessionHandoff) {
      closed.persistence = options.cleanupHold;
    }
  }

  private cancelRunningProviderSubagents(parentAgentId: string): void {
    for (const subagent of this.providerSubagents.list(parentAgentId)) {
      if (subagent.status !== "running") {
        continue;
      }
      const event = this.providerSubagents.apply(parentAgentId, subagent.provider, {
        type: "upsert",
        id: subagent.id,
        status: "canceled",
      });
      this.dispatch({ type: "provider_subagent", event });
    }
  }

  #isIdleFactoryPiSession(agent: ManagedAgent): boolean {
    return (
      agent.provider === "pi" &&
      agent.config.providerOptions?.factorySessionGoal !== undefined &&
      agent.lifecycle === "idle" &&
      !agent.activeForegroundTurnId &&
      !this.#runs.hasRun(agent.id)
    );
  }

  async archiveAgent(agentId: string): Promise<{ archivedAt: string }> {
    if (this.sessionHandoffs.has(agentId)) {
      const canceled = await this.cancelAgentRun(agentId);
      if (canceled.status === "refused") throw new AgentRunCancellationError(agentId, "stop");
    }
    return this.#runLifecycleMutation(agentId, async () => {
      if (this.#agents.has(agentId)) return this.archiveAgentUnlocked(agentId);
      const archivedAt = new Date().toISOString();
      await this.archiveSnapshot(agentId, archivedAt);
      return { archivedAt };
    });
  }

  private async archiveAgentUnlocked(agentId: string): Promise<{ archivedAt: string }> {
    const agent = this.#requireAgent(agentId);
    this.#assertGenericWorkAllowed(agent);
    if (!this.registry) {
      throw new Error("Agent storage is not configured");
    }

    await this.registry.applySnapshot(agent, {
      internal: agent.internal,
    });
    const stored = await this.registry.get(agentId);
    if (!stored) {
      throw new Error(`Agent ${agentId} not found in storage after snapshot`);
    }

    const { archivedAt } = await this.markRecordArchived(stored);
    agent.updatedAt = new Date(archivedAt);
    const errors: unknown[] = [];
    let closeSucceeded = false;
    try {
      await this.closeAgent(agentId);
      closeSucceeded = true;
    } catch (error) {
      errors.push(error);
    }
    // Removal from the live map happens before session cleanup. Retained
    // timeline/provider-subagent state is disposable only after every close
    // step completed, not merely after that early removal.
    if (closeSucceeded) {
      try {
        this.discardRetainedAgentState(agentId);
      } catch (error) {
        errors.push(error);
      }
    }

    try {
      await this.cascadeArchiveChildren(agentId);
    } catch (error) {
      errors.push(error);
    }
    if (errors.length === 1) {
      throw errors[0];
    }
    if (errors.length > 1) {
      throw new AggregateError(errors, `Failed to complete archive of ${agentId}`);
    }

    return { archivedAt };
  }

  // Children created via the MCP `create_agent` tool carry the parent-agent-id
  // label pointing back at the caller. Archiving the parent cascades to those
  // children so subagent fleets don't outlive their orchestrator. Detached
  // handoff agents omit this label, so they stand outside the cascade.
  private async cascadeArchiveChildren(parentAgentId: string): Promise<void> {
    const registry = this.registry;
    if (!registry) {
      return;
    }
    const records = await registry.list();
    const parent = records.find((record) => record.id === parentAgentId);
    if (!parent) {
      throw new Error(`Archived parent ${parentAgentId} not found in storage`);
    }
    const childErrors: unknown[] = [];
    for (const record of records) {
      if (record.archivedAt) {
        continue;
      }
      if (record.labels?.[PARENT_AGENT_ID_LABEL] !== parentAgentId) {
        continue;
      }
      try {
        const child = await registry.get(record.id);
        if (!child || child.archivedAt || child.labels?.[PARENT_AGENT_ID_LABEL] !== parentAgentId) {
          continue;
        }
        await this.#runLifecycleMutation(child.id, async () => {
          const currentChild = await registry.get(child.id);
          if (
            !currentChild ||
            currentChild.archivedAt ||
            currentChild.labels?.[PARENT_AGENT_ID_LABEL] !== parentAgentId
          ) {
            return;
          }
          if (shouldDetachFromArchivedParent(parent, currentChild)) {
            await this.detachAgentUnlocked(currentChild.id);
          } else if (this.#agents.has(currentChild.id)) {
            await this.archiveAgentUnlocked(currentChild.id);
          } else {
            await this.archiveSnapshot(currentChild.id, new Date().toISOString());
          }
        });
      } catch (error) {
        this.logger.error(
          { err: error, parentAgentId, childAgentId: record.id },
          "Failed to complete child archive cascade",
        );
        childErrors.push(error);
      }
    }
    if (childErrors.length === 1) {
      throw childErrors[0];
    }
    if (childErrors.length > 1) {
      throw new AggregateError(childErrors, `Failed to archive children of ${parentAgentId}`);
    }
  }

  private async markRecordArchived(record: StoredAgentRecord): Promise<ArchivedStoredAgentRecord> {
    const registry = this.requireRegistry();
    const archivedAt = new Date().toISOString();
    const archivedRecord = buildArchivedAgentRecord(record, { archivedAt, updatedAt: archivedAt });

    await registry.upsert(archivedRecord);

    await this.archiveNativeSessionBestEffort(record.provider, record.persistence);

    if (this.#agents.has(record.id)) {
      this.notifyAgentState(record.id);
    } else if (!archivedRecord.internal) {
      this.dispatchArchivedStoredAgent(archivedRecord);
    }

    await this.fireAgentArchived(record.id);

    return archivedRecord;
  }

  private async fireAgentArchived(agentId: string): Promise<void> {
    const callback = this.onAgentArchived;
    if (!callback) {
      return;
    }
    try {
      await callback(agentId);
    } catch (error) {
      this.logger.warn({ err: error, agentId }, "onAgentArchived callback failed");
    }
  }

  private dispatchArchivedStoredAgent(record: StoredAgentRecord): void {
    const updatedAt = new Date(record.updatedAt);
    this.dispatch({
      type: "agent_state",
      agent: {
        id: record.id,
        provider: record.provider,
        cwd: record.cwd,
        workspaceId: record.workspaceId,
        owner: record.owner,
        session: null,
        capabilities: STORED_AGENT_CAPABILITIES,
        config: buildStoredAgentConfig(record),
        runtimeInfo: undefined,
        lifecycle: "closed",
        createdAt: new Date(record.createdAt),
        updatedAt,
        availableModes: [],
        features: record.features,
        currentModeId: record.lastModeId ?? null,
        pendingPermissions: new Map(),
        bufferedPermissionResolutions: new Map(),
        inFlightPermissionResponses: new Set(),
        pendingReplacement: false,
        activeForegroundTurnId: null,
        activeTurnId: null,
        activeTurnStartedAt: null,
        foregroundTurnWaiters: new Set(),
        finalizedForegroundTurnIds: new Set(),
        unsubscribeSession: null,
        persistence: record.persistence ?? null,
        historyPrimed: true,
        lastUserMessageAt: record.lastUserMessageAt ? new Date(record.lastUserMessageAt) : null,
        lastUsage: undefined,
        lastError: record.lastError ?? undefined,
        attention: { requiresAttention: false },
        internal: record.internal,
        labels: record.labels,
      },
    });
  }

  async setAgentMode(agentId: string, modeId: string): Promise<AgentProviderNotice | null> {
    const agent = this.#requireSessionAgent(agentId);
    this.#assertGenericWorkAllowed(agent);
    const notice = (await agent.session.setMode(modeId)) ?? null;
    await this.drainSessionEvents(agentId);
    const currentMode = (await agent.session.getCurrentMode()) ?? modeId;
    agent.config.modeId = currentMode ?? undefined;
    agent.currentModeId = currentMode;
    // Update runtimeInfo to reflect the new mode
    if (agent.runtimeInfo) {
      agent.runtimeInfo = { ...agent.runtimeInfo, modeId: currentMode };
    }
    this.touchUpdatedAt(agent);
    this.emitState(agent);
    return notice;
  }

  async setAgentModel(agentId: string, modelId: string | null): Promise<void> {
    const agent = this.#requireSessionAgent(agentId);
    this.#assertGenericWorkAllowed(agent);
    const normalizedModelId =
      typeof modelId === "string" && modelId.trim().length > 0 ? modelId : null;

    const selection = this.modelSelections.get(agent) ?? { revision: 0, pending: 0 };
    selection.revision++;
    selection.pending++;
    this.modelSelections.set(agent, selection);
    const control = this.advanceRecoveryControl(agentId);
    try {
      await control.persisted;
      if (agent.session.setModel) {
        await agent.session.setModel(normalizedModelId);
      }
      await this.drainSessionEvents(agentId);

      agent.config.model = normalizedModelId ?? undefined;
      if (agent.runtimeInfo) {
        agent.runtimeInfo = { ...agent.runtimeInfo, model: normalizedModelId };
      }
      this.touchUpdatedAt(agent);
      this.emitState(agent);
    } finally {
      selection.pending--;
    }
  }

  /** Factory session goals use the provider's acknowledged control channel. */
  async getFactorySessionGoal(
    agentId: string,
    authority: FactoryWorkAuthority,
  ): Promise<FactorySessionGoalState> {
    return this.#runLifecycleMutation(agentId, async () => {
      const agent = await this.#loadFactoryPiSession(agentId, authority);
      const expected = this.#requireFactoryWorkOwner(agent, authority);
      if (!agent.session.getFactorySessionGoal)
        throw new Error("Factory session goals unavailable");
      const state = await agent.session.getFactorySessionGoal(
        this.#factorySessionTokens.get(agentId),
        () => {
          this.#requireFactoryWorkOwner(agent, authority);
        },
      );
      this.#requireFactoryWorkOwner(agent, authority);
      this.#validateFactoryGoalState(agent, expected, state);
      return state;
    });
  }

  async transitionFactorySessionGoal(
    agentId: string,
    transition: FactorySessionGoalTransition,
    authority: FactoryWorkAuthority,
  ): Promise<FactorySessionGoalState> {
    return this.#runLifecycleMutation(agentId, async () => {
      const agent = await this.#loadFactoryPiSession(agentId, authority);
      const expected = this.#requireFactoryWorkOwner(agent, authority);
      if (transition.goalId !== expected.goalId || transition.generation !== expected.generation) {
        throw new Error("Factory goal identity does not match the agent");
      }
      if (agent.activeForegroundTurnId || this.#runs.hasRun(agentId))
        throw new Error("Factory goal cannot transition while a turn is active");
      if (!agent.session.transitionFactorySessionGoal)
        throw new Error("Factory session goals unavailable");
      const state = await agent.session.transitionFactorySessionGoal(
        transition,
        this.#factorySessionTokens.get(agentId),
        () => {
          this.#requireFactoryWorkOwner(agent, authority);
        },
      );
      this.#requireFactoryWorkOwner(agent, authority);
      this.#validateFactoryGoalState(agent, expected, state);
      return state;
    });
  }

  #requireFactoryGoalOwnership(
    agent: ActiveManagedAgent,
    pluginClientId: string,
  ): {
    goalId: string;
    generation: number;
    objectiveDigest: string;
  } {
    if (agent.provider !== "pi") throw new Error("Factory session goals require Pi");
    const ownership = this.#factoryGoalOwnership.get(agent.id);
    if (!pluginClientId.startsWith("plugin:") || ownership?.owner !== pluginClientId) {
      throw new Error("Factory goal is owned by another plugin session");
    }
    const raw = ownership.goal;
    const parsed = z
      .object({
        scope: z.enum(["station", "governor", "intake"]),
        goalId: z.string().min(1),
        generation: z.number().int().nonnegative(),
        objectiveDigest: z.string().regex(/^[a-f0-9]{64}$/),
        factoryId: z.string().optional(),
        stationId: z.string().optional(),
        intakeId: z.string().optional(),
      })
      .safeParse(raw);
    if (!parsed.success) throw new Error("Agent has no valid Factory session goal");
    const goal = parsed.data;
    const labels = agent.labels;
    if (goal.scope === "intake") {
      if (!goal.intakeId || labels["openkals.factory.intake-id"] !== goal.intakeId)
        throw new Error("Factory goal ownership does not match agent labels");
    } else if (
      !goal.factoryId ||
      labels["openkals.factory.id"] !== goal.factoryId ||
      (goal.scope === "station" &&
        (!goal.stationId ||
          labels["openkals.factory.station"] !== goal.stationId ||
          labels["openkals.factory.generation"] !== String(goal.generation))) ||
      (goal.scope === "governor" && labels["openkals.factory.role"] !== "governor")
    ) {
      throw new Error("Factory goal ownership does not match agent labels");
    }
    return goal;
  }

  #validateFactoryGoalState(
    agent: ActiveManagedAgent,
    expected: { goalId: string; generation: number; objectiveDigest: string },
    state: FactorySessionGoalState,
  ): void {
    const valid = z
      .object({
        version: z.literal(1),
        goalId: z.string().min(1),
        generation: z.number().int().nonnegative(),
        objectiveDigest: z.string().regex(/^[a-f0-9]{64}$/),
        sessionId: z.string().min(1),
        status: z.enum(["active", "paused", "blocked", "completed"]),
        revision: z.number().int().nonnegative(),
        visibility: z.literal("branch-visible"),
      })
      .safeParse(state);
    const sessionId =
      agent.session.id ?? agent.persistence?.sessionId ?? agent.runtimeInfo?.sessionId;
    if (
      !valid.success ||
      !sessionId ||
      state.sessionId !== sessionId ||
      state.goalId !== expected.goalId ||
      state.generation !== expected.generation ||
      state.objectiveDigest !== expected.objectiveDigest
    )
      throw new Error("Factory session goal acknowledgement does not match the agent");
  }

  #assertGenericWorkAllowed(agent: ManagedAgent): void {
    this.cancelReservedQuotaRecovery(agent.id);
    this.assertNoSessionHandoff(agent.id);
    if (
      this.#factoryGoalOwnership.has(agent.id) ||
      agent.config.providerOptions?.factorySessionGoal !== undefined
    ) {
      throw new Error("Factory-managed goal work requires the owning plugin's scheduling API");
    }
  }

  #requireFactoryWorkOwner(
    agent: ActiveManagedAgent,
    authority: FactoryWorkAuthority,
  ): {
    goalId: string;
    generation: number;
    objectiveDigest: string;
  } {
    const owner = this.#factoryWorkAuthorityVerifier?.owner(authority);
    if (!owner) throw new Error("Factory work authority is missing or revoked");
    if (this.#factorySessionsInitializing.has(agent.id))
      throw new Error("Factory session creation has not completed");
    return this.#requireFactoryGoalOwnership(agent, owner);
  }

  #assertFactoryRequestNotRecovering(
    agentId: string,
    input: Pick<FactorySessionGoalTransition, "goalId" | "generation">,
    authority: FactoryWorkAuthority,
  ): void {
    const handoff = this.sessionHandoffs.get(agentId);
    if (!handoff?.managedPiSource) return;
    const source = handoff.source.config.providerOptions!;
    const goal = PiFactorySessionGoalSchema.parse(source.factorySessionGoal);
    if (
      input.goalId !== goal.goalId ||
      input.generation !== goal.generation ||
      this.#factoryWorkAuthorityVerifier?.owner(authority) !== source.factoryGoalOwner
    )
      throw new Error("Factory recovery belongs to another source or owner");
    this.assertNoSessionHandoff(agentId);
  }

  async supportsFactoryPiGoals(authority: FactoryWorkAuthority): Promise<boolean> {
    if (!this.#factoryWorkAuthorityVerifier?.owner(authority))
      throw new Error("Factory work authority is missing or revoked");
    const client = this.clients.get("pi");
    if (
      this.providerEnabled.get("pi") === false ||
      !this.#factoryPiReservations ||
      !client?.supportsFactorySessionGoals
    )
      return false;
    const supported = await client.supportsFactorySessionGoals().catch(() => false);
    if (!this.#factoryWorkAuthorityVerifier?.owner(authority))
      throw new Error("Factory work authority is missing or revoked");
    return supported;
  }

  async startFactoryGoalTurn(
    agentId: string,
    input: {
      dispatchId: string;
      goalId: string;
      generation: number;
      expectedRevision: number;
      prompt: string;
      messageId?: string;
    },
    authority: FactoryWorkAuthority,
  ): Promise<{ turnId: string }> {
    this.#assertFactoryRequestNotRecovering(agentId, input, authority);
    return this.#runLifecycleMutation(agentId, async () => {
      const agent = await this.#loadFactoryPiSession(agentId, authority);
      const expected = this.#requireFactoryWorkOwner(agent, authority);
      if (input.goalId !== expected.goalId || input.generation !== expected.generation)
        throw new Error("Factory work identity does not match the agent");
      this.cancelReservedQuotaRecovery(agentId);
      this.assertNoSessionHandoff(agentId);
      const fingerprint = createHash("sha256").update(JSON.stringify(input)).digest("hex");
      const dispatches = this.#factoryWorkDispatches.get(agentId) ?? new Map();
      const previous = dispatches.get(input.dispatchId);
      if (previous) {
        if (previous.fingerprint !== fingerprint)
          throw new Error("Factory dispatch ID was reused with different data");
        if (!previous.turnId)
          throw new Error("Factory dispatch outcome is unknown; recovery is required");
        return { turnId: previous.turnId };
      }
      if (dispatches.size >= 10_000)
        throw new Error("Factory dispatch limit reached; recovery is required");
      if (!agent.session.getFactorySessionGoal)
        throw new Error("Factory session goals unavailable");
      const state = await agent.session.getFactorySessionGoal(
        this.#factorySessionTokens.get(agentId),
        () => {
          this.#requireFactoryWorkOwner(agent, authority);
          this.assertNoSessionHandoff(agentId);
        },
      );
      this.#requireFactoryWorkOwner(agent, authority);
      this.assertNoSessionHandoff(agentId);
      this.#validateFactoryGoalState(agent, expected, state);
      if (state.status !== "active" || state.revision !== input.expectedRevision)
        throw new Error("Factory goal is not active at the expected revision");
      const attempt = z
        .object({ version: z.literal(1), attemptId: z.string().min(1).max(256) })
        .strict()
        .parse(agent.config.providerOptions?.factorySessionAttempt);
      const owner = this.#factoryWorkAuthorityVerifier?.owner(authority);
      if (!owner || !this.#factoryPiReservations)
        throw new Error("Factory work authority or durable admissions are unavailable");
      if (
        !(await this.#factoryPiReservations.claimTurn(
          owner,
          attempt.attemptId,
          agentId,
          input.dispatchId,
          fingerprint,
        ))
      )
        throw new Error(
          "[FACTORY_TURN_RESULT_UNCERTAIN] Factory dispatch was already admitted; its acknowledgement is unavailable after restart.",
        );
      this.#requireFactoryWorkOwner(agent, authority);
      this.assertNoSessionHandoff(agentId);
      const promptDigest = createHash("sha256").update(input.prompt, "utf8").digest("hex");
      dispatches.set(input.dispatchId, { fingerprint, promptDigest, turnId: null });
      this.#factoryWorkDispatches.set(agentId, dispatches);
      const iterator = this.#streamAgentInternal(agentId, input.prompt, {
        ...(input.messageId ? { clientMessageId: input.messageId } : {}),
        factorySessionToken: this.#factorySessionTokens.get(agentId),
        factoryWorkAdmission: () => {
          this.#requireFactoryWorkOwner(agent, authority);
          this.assertNoSessionHandoff(agentId);
        },
      });
      const first = await iterator.next();
      if (first.done || first.value.type !== "turn_started" || !first.value.turnId)
        throw new Error("Factory work did not acknowledge a started turn");
      const evidence: FactoryTurnEvidence = {
        fingerprint,
        promptDigest,
        turnId: first.value.turnId,
      };
      dispatches.set(input.dispatchId, evidence);
      this.#factoryWorkDispatches.set(agentId, dispatches);
      evidence.receipt = this.#collectFactoryTurnReceipt(
        iterator,
        input,
        first.value.turnId,
        evidence,
        dispatches,
        { owner, attemptId: attempt.attemptId, agentId },
      );
      return { turnId: first.value.turnId };
    });
  }

  async #collectFactoryTurnReceipt(
    iterator: AsyncGenerator<AgentStreamEvent>,
    input: { dispatchId: string; goalId: string; generation: number },
    turnId: string,
    evidence: FactoryTurnEvidence,
    dispatches: Map<string, FactoryTurnEvidence>,
    admission: { owner: string; attemptId: string; agentId: string },
  ): Promise<FactoryTurnReceipt | null> {
    const timeline: AgentTimelineItem[] = [];
    let size = 0;
    let invalid = false;
    try {
      for await (const event of iterator) {
        if (getAgentStreamEventTurnId(event) !== turnId) invalid = true;
        if (event.type === "timeline") {
          if (invalid) continue;
          size += Buffer.byteLength(JSON.stringify(event.item));
          if (size > FACTORY_TURN_MAX_BYTES || timeline.length >= 10_000) {
            invalid = true;
            timeline.length = 0;
          } else {
            timeline.push(event.item);
          }
          continue;
        }
        if (
          event.type !== "turn_completed" &&
          event.type !== "turn_failed" &&
          event.type !== "turn_canceled"
        )
          continue;
        if (invalid) return null;
        const resultText = this.machineResultText(
          "pi",
          this.getLastAssistantMessageSegmentFromTimeline(timeline),
        );
        let error: string | null = null;
        let outcome: FactoryTurnReceipt["outcome"] = "completed";
        if (event.type === "turn_failed") {
          error = event.error;
          outcome = "failed";
        }
        if (event.type === "turn_canceled") {
          error = event.reason;
          outcome = "canceled";
        }
        const receipt: FactoryTurnReceipt = {
          version: 1,
          dispatchId: input.dispatchId,
          goalId: input.goalId,
          generation: input.generation,
          turnId,
          outcome,
          resultText,
          error,
        };
        const bytes = Buffer.byteLength(JSON.stringify(receipt));
        const retained = [...dispatches.values()].reduce(
          (sum, entry) => sum + (entry.resultBytes ?? 0),
          0,
        );
        if (bytes > FACTORY_TURN_MAX_BYTES || retained + bytes > FACTORY_SESSION_RECEIPT_MAX_BYTES)
          return null;
        if (!this.#factoryPiTurnResults) return null;
        await this.#factoryPiTurnResults.save(
          admission.owner,
          admission.attemptId,
          admission.agentId,
          evidence.fingerprint,
          receipt,
          evidence.promptDigest,
        );
        evidence.resultBytes = bytes;
        return receipt;
      }
    } catch {
      // A failed stream or result write does not constitute durable terminal evidence.
      // Do not log task content.
    }
    return null;
  }

  async waitFactoryGoalTurn(
    agentId: string,
    input: {
      dispatchId: string;
      goalId: string;
      generation: number;
      expectedTurnId?: string;
      expectedPromptDigest?: string;
      timeoutMs: number;
    },
    authority: FactoryWorkAuthority,
  ): Promise<{ status: "pending" } | { status: "settled"; receipt: FactoryTurnReceipt }> {
    const agent = this.#requireSessionAgent(agentId);
    const expected = this.#requireFactoryWorkOwner(agent, authority);
    const evidence = this.#factoryWorkDispatches.get(agentId)?.get(input.dispatchId);
    const validTimeout = FactoryGoalTurnWaitSchema.shape.timeoutMs.safeParse(input.timeoutMs);
    if (
      input.goalId !== expected.goalId ||
      input.generation !== expected.generation ||
      !validTimeout.success ||
      (input.expectedTurnId === undefined && input.expectedPromptDigest === undefined)
    )
      throw new Error(
        "[FACTORY_TURN_RESULT_UNCERTAIN] Factory turn identity or evidence is unavailable.",
      );
    if (!evidence) return this.#waitStoredFactoryGoalTurn(agent, input, authority);
    if (
      !evidence.receipt ||
      (input.expectedTurnId !== undefined && evidence.turnId !== input.expectedTurnId) ||
      (input.expectedPromptDigest !== undefined &&
        evidence.promptDigest !== input.expectedPromptDigest)
    )
      throw new Error(
        "[FACTORY_TURN_RESULT_UNCERTAIN] Factory turn identity or evidence is unavailable.",
      );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = Symbol("factory-turn-wait-timeout");
    try {
      const receipt = await Promise.race([
        evidence.receipt,
        new Promise<typeof timeout>((finish) => {
          timer = setTimeout(() => finish(timeout), input.timeoutMs);
        }),
      ]);
      this.#requireFactoryWorkOwner(agent, authority);
      if (this.#factoryWorkDispatches.get(agentId)?.get(input.dispatchId) !== evidence)
        throw new Error(
          "[FACTORY_TURN_RESULT_UNCERTAIN] Factory turn terminal evidence is unavailable.",
        );
      if (receipt === timeout) {
        if (agent.activeForegroundTurnId === evidence.turnId && this.#runs.getRun(agentId))
          return { status: "pending" };
        throw new Error(
          "[FACTORY_TURN_RESULT_UNCERTAIN] Factory turn terminal evidence is unavailable.",
        );
      }
      if (!receipt)
        throw new Error(
          "[FACTORY_TURN_RESULT_UNCERTAIN] Factory turn terminal evidence is unavailable.",
        );
      return { status: "settled", receipt };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async #waitStoredFactoryGoalTurn(
    agent: ActiveManagedAgent,
    input: {
      dispatchId: string;
      goalId: string;
      generation: number;
      expectedTurnId?: string;
      expectedPromptDigest?: string;
    },
    authority: FactoryWorkAuthority,
  ): Promise<{ status: "settled"; receipt: FactoryTurnReceipt }> {
    const attempt = z
      .object({ version: z.literal(1), attemptId: z.string().min(1).max(256) })
      .strict()
      .parse(agent.config.providerOptions?.factorySessionAttempt);
    const owner = this.#factoryWorkAuthorityVerifier?.owner(authority);
    if (!owner || !this.#factoryPiTurnResults)
      throw new Error("Factory work authority or durable results are unavailable");
    const receipt = await this.#factoryPiTurnResults.read(
      owner,
      attempt.attemptId,
      agent.id,
      input.dispatchId,
      input.expectedPromptDigest,
    );
    this.#requireFactoryWorkOwner(agent, authority);
    if (
      !receipt ||
      (input.expectedTurnId !== undefined && receipt.turnId !== input.expectedTurnId) ||
      receipt.goalId !== input.goalId ||
      receipt.generation !== input.generation
    )
      throw new Error(
        "[FACTORY_TURN_RESULT_UNCERTAIN] Factory turn identity or evidence is unavailable.",
      );
    return { status: "settled", receipt };
  }

  async stopFactoryGoalTurn(
    agentId: string,
    input: { dispatchId: string; goalId: string; generation: number; expectedTurnId: string },
    authority: FactoryWorkAuthority,
  ): Promise<AgentRunCancellationResult> {
    return this.#runLifecycleMutation(agentId, async () => {
      const agent = this.#requireSessionAgent(agentId);
      const expected = this.#requireFactoryWorkOwner(agent, authority);
      if (
        input.goalId !== expected.goalId ||
        input.generation !== expected.generation ||
        this.#factoryWorkDispatches.get(agentId)?.get(input.dispatchId)?.turnId !==
          input.expectedTurnId
      )
        throw new Error("Factory stop does not match the admitted dispatch");
      if (agent.activeForegroundTurnId !== input.expectedTurnId) return { status: "not_running" };
      return this.#runForegroundMutation(agentId, async () => {
        this.#requireFactoryWorkOwner(agent, authority);
        if (agent.activeForegroundTurnId !== input.expectedTurnId)
          return { status: "not_running" } as const;
        const run = this.#runs.getRun(agentId);
        if (!run) return { status: "refused" } as const;
        const acknowledged = await this.#interruptSession(
          agent.session,
          agentId,
          this.#factorySessionTokens.get(agentId),
        );
        const settled = await this.waitWithTimeout({
          operation: run.settledPromise,
          timeoutMs: acknowledged
            ? INTERRUPT_SESSION_TIMEOUT_MS
            : this.rescueTimeouts.interruptSessionMs,
        });
        // Never manufacture a terminal event on timeout: this may still be running.
        return { status: settled === "completed" ? "settled" : "refused" } as const;
      });
    });
  }

  async setAgentThinkingOption(
    agentId: string,
    thinkingOptionId: string | null,
  ): Promise<AgentProviderNotice | null> {
    const agent = this.#requireSessionAgent(agentId);
    this.#assertGenericWorkAllowed(agent);
    const normalizedThinkingOptionId =
      typeof thinkingOptionId === "string" && thinkingOptionId.trim().length > 0
        ? thinkingOptionId
        : null;

    let notice: AgentProviderNotice | null = null;
    if (agent.session.setThinkingOption) {
      notice = (await agent.session.setThinkingOption(normalizedThinkingOptionId)) ?? null;
    }
    await this.drainSessionEvents(agentId);

    agent.config.thinkingOptionId = normalizedThinkingOptionId ?? undefined;
    if (agent.runtimeInfo) {
      agent.runtimeInfo = {
        ...agent.runtimeInfo,
        thinkingOptionId: normalizedThinkingOptionId,
      };
    }
    this.touchUpdatedAt(agent);
    this.emitState(agent);
    return notice;
  }

  async setAgentFeature(agentId: string, featureId: string, value: unknown): Promise<void> {
    const agent = this.#requireAgent(agentId);
    this.#assertGenericWorkAllowed(agent);

    if (!agent.session.setFeature) {
      throw new Error("Agent session does not support setting features");
    }

    await agent.session.setFeature(featureId, value);
    await this.drainSessionEvents(agentId);
    agent.config.featureValues = { ...agent.config.featureValues, [featureId]: value };
    this.touchUpdatedAt(agent);
    this.emitState(agent);
  }

  async setTitle(agentId: string, title: string): Promise<void> {
    const agent = this.#requireAgent(agentId);
    const normalizedTitle = title.trim();
    if (!normalizedTitle) {
      return;
    }
    if (
      this.agentsAwaitingInitialSnapshotPersist.has(agent.id) &&
      this.registry &&
      (await this.registry.get(agent.id)) === null
    ) {
      return;
    }
    this.touchUpdatedAt(agent);
    await this.persistSnapshot(agent, { title: normalizedTitle });
    this.emitState(agent, { persist: false });
  }

  async setLabels(agentId: string, labels: Record<string, string>): Promise<void> {
    await this.#runLifecycleMutation(agentId, async () => {
      const agent = this.#requireAgent(agentId);
      await this.writeLabels(agent.id, labels);
    });
  }

  private async writeLabels(agentId: string, patch: AgentLabelPatch): Promise<WriteLabelsResult> {
    const liveAgent = this.#agents.get(agentId);
    if (liveAgent) {
      liveAgent.labels = applyLabelPatch(liveAgent.labels, patch);
      this.touchUpdatedAt(liveAgent);
      await this.persistSnapshot(liveAgent);
      this.emitState(liveAgent, { persist: false });
      const record = this.registry ? await this.registry.get(agentId) : null;
      return { record, live: true };
    }

    const nextRecord = await this.writeStoredMetadata(agentId, { labels: patch });
    return { record: nextRecord, live: false };
  }

  private async writeStoredMetadata(
    agentId: string,
    patch: AgentMetadataPatch,
  ): Promise<StoredAgentRecord> {
    const registry = this.requireRegistry();
    const record = await registry.get(agentId);
    if (!record) {
      throw new Error(`Agent not found: ${agentId}`);
    }

    const nextRecord = {
      ...record,
      ...(patch.title ? { title: patch.title } : {}),
      ...(patch.labels ? { labels: applyLabelPatch(record.labels, patch.labels) } : {}),
      updatedAt: this.nextStoredUpdatedAt(record),
    };
    await registry.upsert(nextRecord);
    return nextRecord;
  }

  async detachAgent(agentId: string): Promise<{
    record: StoredAgentRecord;
    live: boolean;
    previousParentAgentId: string | null;
  }> {
    return this.#runLifecycleMutation(agentId, () => this.detachAgentUnlocked(agentId));
  }

  private async detachAgentUnlocked(agentId: string): Promise<{
    record: StoredAgentRecord;
    live: boolean;
    previousParentAgentId: string | null;
  }> {
    const registry = this.requireRegistry();
    const liveAgent = this.#agents.get(agentId);
    if (liveAgent) {
      const previousParentAgentId = getParentAgentIdFromLabels(liveAgent.labels);
      if (!previousParentAgentId) {
        await this.persistSnapshot(liveAgent);
        const record = await registry.get(agentId);
        if (!record) {
          throw new Error(`Agent not found in storage after detach: ${agentId}`);
        }
        return { record, live: true, previousParentAgentId: null };
      }

      const { record } = await this.writeLabels(agentId, detachedAgentLabelPatch(liveAgent.labels));
      if (!record) {
        throw new Error(`Agent not found in storage after detach: ${agentId}`);
      }
      return { record, live: true, previousParentAgentId };
    }

    const record = await registry.get(agentId);
    if (!record) {
      throw new Error(`Agent not found: ${agentId}`);
    }
    const previousParentAgentId = getParentAgentIdFromLabels(record.labels);
    if (!previousParentAgentId) {
      return { record, live: false, previousParentAgentId: null };
    }

    const result = await this.writeLabels(agentId, detachedAgentLabelPatch(record.labels));
    if (!result.record) {
      throw new Error(`Agent not found in storage after detach: ${agentId}`);
    }
    return { record: result.record, live: false, previousParentAgentId };
  }

  notifyAgentState(agentId: string): void {
    const agent = this.#agents.get(agentId);
    if (!agent || agent.internal) {
      return;
    }
    this.touchUpdatedAt(agent);
    this.emitState(agent);
  }

  async clearAgentAttention(agentId: string): Promise<void> {
    const agent = this.#requireAgent(agentId);
    if (agent.attention.requiresAttention) {
      agent.attention = { requiresAttention: false };
      await this.persistSnapshot(agent);
      this.emitState(agent, { persist: false });
    }
  }

  async archiveSnapshot(agentId: string, archivedAt: string): Promise<StoredAgentRecord> {
    const registry = this.requireRegistry();
    const liveAgent = this.getAgent(agentId);
    if (liveAgent) this.#assertGenericWorkAllowed(liveAgent);
    if (liveAgent) {
      await this.persistSnapshot(liveAgent, {
        internal: liveAgent.internal,
      });
    }

    const record = await registry.get(agentId);
    if (!record) {
      throw new Error(`Agent not found: ${agentId}`);
    }
    if (record.config?.providerOptions?.factorySessionGoal !== undefined)
      throw new Error("Factory-managed goal work requires the owning plugin's scheduling API");

    const nextRecord = buildArchivedAgentRecord(record, { archivedAt });
    await registry.upsert(nextRecord);

    await this.archiveNativeSessionBestEffort(record.provider, record.persistence);

    if (this.#agents.has(agentId)) {
      this.notifyAgentState(agentId);
    } else {
      this.discardRetainedAgentState(agentId);
      if (!nextRecord.internal) {
        this.dispatchArchivedStoredAgent(nextRecord);
      }
    }

    await this.fireAgentArchived(agentId);
    await this.cascadeArchiveChildren(agentId);

    return nextRecord;
  }

  async unarchiveSnapshot(
    agentId: string,
    updates?: { workspaceId?: string; labels?: AgentLabelPatch },
  ): Promise<boolean> {
    const registry = this.requireRegistry();
    const record = await registry.get(agentId);
    if (!record || !record.archivedAt) {
      return false;
    }

    await this.unarchiveNativeSession(record.provider, record.persistence);

    await registry.upsert({
      ...record,
      ...(updates?.workspaceId ? { workspaceId: updates.workspaceId } : {}),
      ...(updates?.labels ? { labels: applyLabelPatch(record.labels, updates.labels) } : {}),
      archivedAt: null,
      updatedAt: new Date().toISOString(),
    });

    if (this.getAgent(agentId)) {
      this.notifyAgentState(agentId);
    }
    return true;
  }

  async unarchiveSnapshotByHandle(handle: AgentPersistenceHandle): Promise<void> {
    const registry = this.requireRegistry();
    const records = await registry.list();
    const matched = records.find(
      (record) =>
        record.persistence?.provider === handle.provider &&
        record.persistence?.sessionId === handle.sessionId,
    );
    if (!matched) {
      return;
    }

    await this.unarchiveSnapshot(matched.id);
  }

  async updateAgentMetadata(
    agentId: string,
    updates: {
      title?: string;
      labels?: Record<string, string>;
    },
  ): Promise<void> {
    await this.#runLifecycleMutation(agentId, () =>
      this.updateAgentMetadataUnlocked(agentId, updates),
    );
  }

  private async updateAgentMetadataUnlocked(
    agentId: string,
    updates: {
      title?: string;
      labels?: Record<string, string>;
    },
  ): Promise<void> {
    const liveAgent = this.getAgent(agentId);
    if (liveAgent) {
      if (updates.title) {
        await this.setTitle(agentId, updates.title);
      }
      if (updates.labels) {
        await this.writeLabels(agentId, updates.labels);
      }
      return;
    }

    await this.writeStoredMetadata(agentId, updates);
  }

  async #runLifecycleMutation<T>(agentId: string, mutation: () => Promise<T>): Promise<T> {
    // Parent cascade classifies a child inside the same lane used by open-tab
    // label writes, so a received ownership update cannot be overtaken.
    const previous = this.#lifecycleMutationTails.get(agentId) ?? Promise.resolve();
    const result = previous.catch(() => undefined).then(mutation);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.#lifecycleMutationTails.set(agentId, tail);
    void tail.finally(() => {
      if (this.#lifecycleMutationTails.get(agentId) === tail) {
        this.#lifecycleMutationTails.delete(agentId);
      }
    });
    return result;
  }

  async runAgent(
    agentId: string,
    prompt: AgentPromptInput,
    options?: AgentRunOptions,
  ): Promise<AgentRunResult> {
    const events = this.streamAgent(agentId, prompt, options);
    const timeline: AgentTimelineItem[] = [];
    let finalText = "";
    let usage: AgentUsage | undefined;
    let canceled = false;

    for await (const event of events) {
      if (event.type === "timeline") {
        timeline.push(event.item);
      } else if (event.type === "turn_completed") {
        usage = event.usage;
      } else if (event.type === "turn_failed") {
        throw new Error(this.formatTurnFailedMessage(event));
      } else if (event.type === "turn_canceled") {
        canceled = true;
      }
    }

    const agent = this.#requireAgent(agentId);
    finalText =
      this.machineResultText(
        agent.provider,
        this.getLastAssistantMessageSegmentFromTimeline(timeline),
      ) ?? "";
    const sessionId = agent.persistence?.sessionId;
    if (!sessionId) {
      throw new Error(`Agent ${agentId} has no persistence.sessionId after run completed`);
    }
    return {
      sessionId,
      finalText,
      usage,
      timeline,
      canceled,
    };
  }

  /**
   * Try to run a prompt out-of-band — i.e. without allocating a foreground turn
   * and without canceling any active turn. Returns true when the session
   * accepted the prompt as a side-effect command (e.g. /goal pause). Events
   * emitted by the handler flow through dispatchStream so they persist and
   * broadcast like normal timeline events.
   */
  async tryRunOutOfBand(
    agentId: string,
    prompt: AgentPromptInput,
    options?: AgentRunOptions,
  ): Promise<boolean> {
    options = withAuthoredMessageId(options);
    const agent = this.#requireSessionAgent(agentId);
    this.#assertGenericWorkAllowed(agent);
    const handler = agent.session.tryHandleOutOfBand?.(prompt);
    if (!handler) {
      return false;
    }
    const controlEpoch = handler.preservesRecoveryOwner
      ? this.recoveryControlEpochs.get(agentId)
      : {};
    if (!handler.preservesRecoveryOwner) this.recoveryControlEpochs.set(agentId, controlEpoch!);
    if (
      !handler.preservesRecoveryOwner &&
      !(await this.registry?.preservesRecoveryOwner(agentId, prompt))
    )
      await this.registry?.invalidateRecoveryControl(agentId);
    if (this.recoveryControlEpochs.get(agentId) !== controlEpoch)
      throw new Error("The command was superseded before provider startup");
    if (options?.clientMessageId) {
      this.recordSubmittedPrompt(agent, prompt, options.clientMessageId, {
        author: options.messageAuthor,
      });
      this.emitState(agent);
    }
    const dispatch = (event: AgentStreamEvent): void => {
      event = normalizeProviderStreamEvent(event);
      // Persist timeline items so they show up in fetchAgentTimeline; broadcast
      // for live subscribers. Other event types are broadcast only.
      if (event.type === "timeline") {
        this.touchUpdatedAt(agent);
        const row = this.recordTimeline(agent.id, event.item);
        this.dispatchStream(agent.id, event, {
          seq: row.seq,
          epoch: this.timelineStore.getEpoch(agent.id),
          timestamp: row.timestamp,
        });
        return;
      }
      this.dispatchStream(agent.id, event, { timestamp: new Date().toISOString() });
    };
    try {
      await handler.run({ emit: dispatch });
    } catch (error) {
      const text = error instanceof Error ? error.message : "Out-of-band command failed";
      dispatch({
        type: "timeline",
        provider: agent.provider,
        item: { type: "assistant_message", text: `[Error] ${text}` },
      });
      // Callers must not advance past a side-effect command that never succeeded.
      throw error;
    } finally {
      // Quiet native goal ownership must be durable before either success or
      // failure is acknowledged; idle display state cannot authorize replay.
      if (this.#agents.get(agentId) === agent) {
        const handle = agent.session.describePersistence();
        if (handle) agent.persistence = attachPersistenceCwd(handle, agent.cwd);
        await this.persistSnapshot(agent);
        this.emitState(agent);
      }
    }
    return true;
  }

  async appendTimelineItem(agentId: string, item: AgentTimelineItem): Promise<void> {
    const agent = this.#requireAgent(agentId);
    item = limitAgentTimelineItemContent(item);
    this.touchUpdatedAt(agent);
    const row = this.recordTimeline(agentId, item);
    this.dispatchStream(
      agentId,
      {
        type: "timeline",
        item,
        provider: agent.provider,
      },
      {
        seq: row.seq,
        epoch: this.timelineStore.getEpoch(agentId),
        timestamp: row.timestamp,
      },
    );
    await this.persistSnapshot(agent);
  }

  async emitLiveTimelineItem(agentId: string, item: AgentTimelineItem): Promise<void> {
    const agent = this.#requireAgent(agentId);
    this.touchUpdatedAt(agent);
    this.dispatchStream(agentId, {
      type: "timeline",
      item,
      provider: agent.provider,
    });
  }

  streamAgent(
    agentId: string,
    prompt: AgentPromptInput,
    options?: AgentRunOptions,
  ): AsyncGenerator<AgentStreamEvent> {
    const existingAgent = this.#requireSessionAgent(agentId);
    this.#assertGenericWorkAllowed(existingAgent);
    return this.#streamAgentInternal(agentId, prompt, options);
  }

  #streamAgentInternal(
    agentId: string,
    prompt: AgentPromptInput,
    options?: AgentRunOptions,
    recovery?: { handoff: true },
  ): AsyncGenerator<AgentStreamEvent> {
    options = withAuthoredMessageId(options);
    const existingAgent = this.#requireSessionAgent(agentId);
    this.logger.trace(
      {
        agentId,
        provider: existingAgent.provider,
        sessionId: existingAgent.persistence?.sessionId ?? undefined,
        turnId: existingAgent.activeForegroundTurnId ?? undefined,
        lifecycle: existingAgent.lifecycle,
        activeForegroundTurnId: existingAgent.activeForegroundTurnId,
        hasTrackedRun: this.#runs.hasRun(agentId),
        promptType: typeof prompt === "string" ? "string" : "structured",
        hasRunOptions: Boolean(options),
      },
      "agent.manager.stream.request",
    );
    if (existingAgent.activeForegroundTurnId || this.#runs.hasRun(agentId)) {
      this.logger.trace(
        {
          agentId,
          provider: existingAgent.provider,
          sessionId: existingAgent.persistence?.sessionId ?? undefined,
          turnId: existingAgent.activeForegroundTurnId ?? undefined,
          lifecycle: existingAgent.lifecycle,
          hasTrackedRun: this.#runs.hasRun(agentId),
        },
        "agent.manager.stream.reject",
      );
      throw new Error(`Agent ${agentId} already has an active run`);
    }

    const agent = existingAgent;
    const isReplacement = agent.pendingReplacement;
    agent.lastError = undefined;

    const pendingRun = this.#runs.createPendingRun(agentId);
    pendingRun.nativeStartup = "admission";
    const control = recovery
      ? { epoch: this.recoveryControlEpochs.get(agentId), persisted: Promise.resolve() }
      : this.advanceRecoveryControl(agentId);

    void control.persisted.catch(() => {});

    const streamForwarder = async function* streamForwarder(this: AgentManager) {
      let turnId: string;
      let turnStream: ReturnType<AgentRunState["createTurnStream"]> | null = null;
      try {
        await control.persisted;
        this.assertRecoveryStartCurrent(agent, pendingRun, control.epoch);
        pendingRun.nativeStartup = "requested";
        const result = await agent.session.startTurn(
          prompt,
          recoveryRunOptions({
            options,
            handoff: recovery?.handoff,
            admission: () => this.assertRecoveryStartCurrent(agent, pendingRun, control.epoch),
          }),
        );
        turnId = result.turnId;
        if (!this.startupOutcomeIsCurrent(agent, pendingRun, control.epoch))
          throw new Error("The native startup acknowledgement belongs to a superseded runtime");
      } catch (error) {
        return await this.rejectNativeStartup({
          agent,
          prompt,
          options,
          pending: pendingRun,
          epoch: control.epoch,
          error,
        });
      }

      if (isReplacement) {
        agent.pendingReplacement = false;
      }
      const turnStartedAt = new Date();
      pendingRun.started = true;
      pendingRun.turnId = turnId;
      agent.activeForegroundTurnId = turnId;
      this.openActiveTurn(agent, turnId, turnStartedAt);
      agent.lifecycle = "running";
      this.touchUpdatedAt(agent);
      // AgentManager owns the accepted-turn boundary. Publish liveness before the canonical
      // prompt so clients can retire optimistic activity without painting an idle frame.
      // The provider's duplicate start for this turn is suppressed at the ingestion boundary.
      this.dispatchStream(
        agent.id,
        { type: "turn_started", provider: agent.provider, turnId },
        { timestamp: turnStartedAt.toISOString() },
      );
      const stagedSubmittedPromptEcho = options?.clientMessageId
        ? pendingRun.stagedEvents.find(
            (event): event is Extract<AgentStreamEvent, { type: "timeline" }> =>
              event.type === "timeline" &&
              event.item.type === "user_message" &&
              event.item.clientMessageId === options.clientMessageId,
          )
        : undefined;
      if (options?.clientMessageId) {
        this.recordSubmittedPrompt(agent, prompt, options.clientMessageId, {
          messageId: options.clientMessageId,
          turnId,
          author: options.messageAuthor,
          outputSchema: options.outputSchema,
          providerMessageId:
            stagedSubmittedPromptEcho?.item.type === "user_message"
              ? stagedSubmittedPromptEcho.item.messageId
              : undefined,
        });
      }
      for (const stagedEvent of pendingRun.stagedEvents.splice(0)) {
        const isAcceptedTurnStart =
          stagedEvent.type === "turn_started" && getAgentStreamEventTurnId(stagedEvent) === turnId;
        if (isAcceptedTurnStart || stagedEvent === stagedSubmittedPromptEcho) {
          continue;
        }
        this.enqueueSessionEvent(agent.id, stagedEvent);
      }
      this.emitState(agent);
      this.logger.trace(
        {
          agentId,
          provider: agent.provider,
          sessionId: agent.persistence?.sessionId ?? undefined,
          turnId,
          lifecycle: agent.lifecycle,
          activeForegroundTurnId: agent.activeForegroundTurnId,
        },
        "agent.manager.stream.start",
      );

      turnStream = this.#runs.createTurnStream(turnId);
      this.#runs.addWaiter(agent, turnStream.waiter);

      try {
        const acceptedTurnStartedEvent: AgentStreamEvent = {
          type: "turn_started",
          provider: agent.provider,
          turnId,
        };
        yield acceptedTurnStartedEvent;
        for await (const event of turnStream.events(isTurnTerminalEvent)) {
          yield event;
        }
      } finally {
        if (turnStream) {
          this.#runs.deleteWaiter(agent, turnStream.waiter);
        }
        this.#runs.settleForegroundRun(agentId, pendingRun.token);
        if (!agent.activeForegroundTurnId) {
          await this.refreshRuntimeInfo(agent);
        }
      }
    }.call(this);

    return streamForwarder;
  }

  private finalizeForegroundTurn(agent: ActiveManagedAgent, turnId?: string): void {
    const mutableAgent = agent;
    if (turnId) {
      this.#runs.rememberFinalizedTurn(mutableAgent, turnId);
    }
    mutableAgent.activeForegroundTurnId = null;
    this.applyActiveTurnTerminal(mutableAgent, turnId);
    const terminalError = mutableAgent.lastError;
    const shouldHoldBusyForReplacement = mutableAgent.pendingReplacement && !terminalError;
    let nextLifecycle: "running" | "error" | "idle";
    if (shouldHoldBusyForReplacement) {
      nextLifecycle = "running";
    } else if (terminalError) {
      nextLifecycle = "error";
    } else {
      nextLifecycle = "idle";
    }
    mutableAgent.lifecycle = nextLifecycle;
    const persistenceHandle =
      mutableAgent.session.describePersistence() ??
      (mutableAgent.runtimeInfo?.sessionId
        ? { provider: mutableAgent.provider, sessionId: mutableAgent.runtimeInfo.sessionId }
        : null);
    if (persistenceHandle) {
      mutableAgent.persistence = attachPersistenceCwd(persistenceHandle, mutableAgent.cwd);
    }
    this.logger.trace(
      {
        agentId: agent.id,
        provider: agent.provider,
        sessionId: mutableAgent.persistence?.sessionId ?? undefined,
        turnId,
        lifecycle: mutableAgent.lifecycle,
        terminalError,
        pendingReplacement: mutableAgent.pendingReplacement,
      },
      "agent.manager.finalize",
    );
    if (!shouldHoldBusyForReplacement) {
      this.touchUpdatedAt(mutableAgent);
      this.emitState(mutableAgent);
    }
  }

  private openActiveTurn(agent: ActiveManagedAgent, turnId: string, startedAt: Date): void {
    agent.activeTurnId = turnId;
    agent.activeTurnStartedAt = startedAt;
  }

  private applyActiveTurnTerminal(
    agent: ActiveManagedAgent,
    turnId?: string,
    fromHistory = false,
  ): ActiveTurnTerminalDisposition {
    if (fromHistory) return "stale";
    if (!agent.activeTurnId) return "untracked";
    if (turnId && agent.activeTurnId !== turnId) return "stale";
    agent.activeTurnId = null;
    agent.activeTurnStartedAt = null;
    return "closed_current";
  }

  async replaceAgentRun(
    agentId: string,
    prompt: AgentPromptInput,
    options?: AgentRunOptions,
  ): Promise<AsyncGenerator<AgentStreamEvent>> {
    const snapshot = this.#requireAgent(agentId);
    this.#assertGenericWorkAllowed(snapshot);
    if (
      snapshot.lifecycle !== "running" &&
      !snapshot.activeForegroundTurnId &&
      !this.#runs.hasRun(agentId)
    ) {
      return this.streamAgent(agentId, prompt, options);
    }

    const agent = this.#requireSessionAgent(agentId);
    agent.pendingReplacement = true;
    agent.lifecycle = "running";
    this.touchUpdatedAt(agent);
    this.emitState(agent);

    try {
      await this.cancelAgentRunBefore(agentId, "replace");
      return this.streamAgent(agentId, prompt, options);
    } catch (error) {
      const latest = this.#agents.get(agentId);
      if (latest) {
        latest.pendingReplacement = false;
      }
      throw error;
    }
  }

  async steerAgentRun(
    agentId: string,
    prompt: AgentPromptInput,
    options?: AgentSteerOptions,
  ): Promise<SteerResult> {
    options = withAuthoredMessageId(options);
    const agent = this.#requireSessionAgent(agentId);
    this.#assertGenericWorkAllowed(agent);
    const expectedTurnId = agent.activeForegroundTurnId ?? agent.activeTurnId;
    // Native response formats belong to turn creation, not an already-running turn.
    if (!expectedTurnId || !agent.session.steerActiveTurn || options?.outputSchema) {
      return { status: "unavailable" };
    }
    const result = await this.runSteerAdmission(agent, expectedTurnId, async () => {
      const admission = await agent.session.steerActiveTurn!(prompt, {
        ...providerRunOptions(options),
        expectedTurnId,
      });
      if (admission.status === "accepted") {
        await this.recordAcceptedSteer(
          agent,
          prompt,
          options?.clientMessageId,
          expectedTurnId,
          options?.messageAuthor,
        );
      }
      return admission;
    });
    // An unavailable answer is only safe to fall back from while this admission
    // still owns the active turn. Never let an A admission replace a later B.
    if (result.status === "unavailable" && agent.activeTurnId !== expectedTurnId) {
      throw new Error("Active turn changed before steering could be delivered");
    }
    return result;
  }

  async steerOrReplaceActiveTurn(
    agentId: string,
    prompt: AgentPromptInput,
    options?: AgentSteerOptions,
  ): Promise<ActiveTurnSteerDispatchResult> {
    options = withAuthoredMessageId(options);
    const agent = this.#requireSessionAgent(agentId);
    this.#assertGenericWorkAllowed(agent);
    const expectedTurnId = agent.activeForegroundTurnId ?? agent.activeTurnId;
    if (!expectedTurnId) {
      return { status: "inactive" };
    }

    const result = agent.session.steerActiveTurn
      ? await this.runSteerAdmission(agent, expectedTurnId, async () => {
          const admission = await agent.session.steerActiveTurn!(prompt, {
            ...providerRunOptions(options),
            expectedTurnId,
          });
          if (admission.status === "accepted") {
            await this.recordAcceptedSteer(
              agent,
              prompt,
              options?.clientMessageId,
              expectedTurnId,
              options?.messageAuthor,
            );
          }
          return admission;
        })
      : { status: "unavailable" as const };
    if (result.status === "accepted") {
      return { status: "steered" };
    }

    // Providers without autonomous steering keep their existing dispatch behavior. The shared
    // admission may recognize the turn, but only an accepted steer can own it without replacement.
    if (agent.activeForegroundTurnId === null && agent.activeTurnId === expectedTurnId) {
      return { status: "inactive" };
    }

    await this.beforeSteerUnavailableFallback?.({ agentId, expectedTurnId });
    this.assertSteerAdmissionOwnsTurn(agent, expectedTurnId);
    return {
      status: "replaced",
      iterator: await this.replaceAdmittedForegroundTurn(
        agent,
        expectedTurnId,
        prompt,
        stripSteerOptions(options),
      ),
    };
  }

  private assertSteerAdmissionOwnsTurn(agent: ActiveManagedAgent, expectedTurnId: string): void {
    if (agent.activeTurnId !== expectedTurnId) {
      throw new Error("Active turn changed before steering could be delivered");
    }
  }

  private async runSteerAdmission<T>(
    agent: ActiveManagedAgent,
    expectedTurnId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    return this.#runForegroundMutation(agent.id, async () => {
      await this.drainSessionEvents(agent.id);
      this.agentStreamCoalescer.flushFor(agent.id);
      this.assertSteerAdmissionOwnsTurn(agent, expectedTurnId);
      await this.advanceRecoveryControl(agent.id).persisted;
      this.assertSteerAdmissionOwnsTurn(agent, expectedTurnId);
      const barrier: SteerEventBarrier = { events: [] };
      this.steerEventBarriers.set(agent.id, barrier);
      try {
        return await operation();
      } finally {
        if (this.steerEventBarriers.get(agent.id) === barrier) {
          this.steerEventBarriers.delete(agent.id);
        }
        for (const event of barrier.events) {
          this.enqueueSessionEvent(agent.id, event);
        }
        await this.drainSessionEvents(agent.id);
      }
    });
  }

  async #runForegroundMutation<T>(agentId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.foregroundMutationTails.get(agentId) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(operation);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.foregroundMutationTails.set(agentId, tail);
    try {
      return await run;
    } finally {
      if (this.foregroundMutationTails.get(agentId) === tail) {
        this.foregroundMutationTails.delete(agentId);
      }
    }
  }

  private async replaceAdmittedForegroundTurn(
    agent: ActiveManagedAgent,
    expectedTurnId: string,
    prompt: AgentPromptInput,
    options?: AgentRunOptions,
  ): Promise<AsyncGenerator<AgentStreamEvent>> {
    this.assertSteerAdmissionOwnsTurn(agent, expectedTurnId);
    agent.pendingReplacement = true;
    agent.lifecycle = "running";
    this.touchUpdatedAt(agent);
    this.emitState(agent);

    try {
      await this.cancelAgentRunBefore(agent.id, "replace");
      return this.streamAgent(agent.id, prompt, options);
    } catch (error) {
      const latest = this.#agents.get(agent.id);
      if (latest) {
        latest.pendingReplacement = false;
      }
      throw error;
    }
  }

  private async recordAcceptedSteer(
    agent: ActiveManagedAgent,
    prompt: AgentPromptInput,
    clientMessageId: string | undefined,
    expectedTurnId: string,
    author?: AgentMessageAuthor,
  ): Promise<void> {
    if (!clientMessageId) {
      return;
    }
    const prior = this.timelineStore
      .getRows(agent.id)
      .findLast((row) => row.turnId === expectedTurnId && row.item.type === "user_message");
    this.recordSubmittedPrompt(agent, prompt, clientMessageId, {
      messageId: clientMessageId,
      turnId: expectedTurnId,
      author,
      outputSchema: prior?.item.type === "user_message" ? prior.item.outputSchema : undefined,
    });
    if (this.durableTimelineBuffer) {
      try {
        await this.durableTimelineBuffer.flush(agent.id);
      } catch (error) {
        throw new Error("Steering was accepted but its canonical message could not be persisted", {
          cause: error,
        });
      }
    }
    this.emitState(agent);
  }

  async waitForAgentRunStart(agentId: string, options?: WaitForAgentStartOptions): Promise<void> {
    const snapshot = this.getAgent(agentId);
    if (!snapshot) {
      throw new Error(`Agent ${agentId} not found`);
    }

    const pendingRun = this.#runs.getPendingRun(agentId);
    if ((snapshot.lifecycle === "running" || pendingRun?.started) && !snapshot.pendingReplacement) {
      return;
    }

    if (!snapshot.activeForegroundTurnId && !pendingRun && !snapshot.pendingReplacement) {
      throw new Error(`Agent ${agentId} has no pending run`);
    }

    if (options?.signal?.aborted) {
      throw createAbortError(options.signal, "wait_for_agent_start aborted");
    }

    await new Promise<void>((resolvePromise, reject) => {
      if (options?.signal?.aborted) {
        reject(createAbortError(options.signal, "wait_for_agent_start aborted"));
        return;
      }

      let unsubscribe: (() => void) | null = null;
      let abortHandler: (() => void) | null = null;

      const cleanup = () => {
        if (unsubscribe) {
          try {
            unsubscribe();
          } catch {
            // ignore cleanup errors
          }
          unsubscribe = null;
        }
        if (abortHandler && options?.signal) {
          try {
            options.signal.removeEventListener("abort", abortHandler);
          } catch {
            // ignore cleanup errors
          }
          abortHandler = null;
        }
      };

      const finishOk = () => {
        cleanup();
        resolvePromise();
      };

      const finishErr = (error: unknown) => {
        cleanup();
        reject(error);
      };

      if (options?.signal) {
        abortHandler = () =>
          finishErr(createAbortError(options.signal, "wait_for_agent_start aborted"));
        options.signal.addEventListener("abort", abortHandler, { once: true });
      }

      const checkCurrentState = () => {
        const current = this.getAgent(agentId);
        if (!current) {
          finishErr(new Error(`Agent ${agentId} not found`));
          return true;
        }

        const currentPendingRun = this.#runs.getPendingRun(agentId);
        if (
          (current.lifecycle === "running" || currentPendingRun?.started) &&
          !current.pendingReplacement
        ) {
          finishOk();
          return true;
        }

        // A new pending start clears the previous error before native admission.
        // Keep waiting for that acknowledgement; a fresh failure records lastError.
        if (
          current.lifecycle === "error" &&
          current.lastError !== undefined &&
          !currentPendingRun?.started
        ) {
          finishErr(new Error(current.lastError ?? `Agent ${agentId} failed to start`));
          return true;
        }

        if (!currentPendingRun && !current.activeForegroundTurnId && !current.pendingReplacement) {
          finishErr(new Error(`Agent ${agentId} run finished before starting`));
          return true;
        }

        return false;
      };

      unsubscribe = this.subscribe(
        (event) => {
          if (event.type !== "agent_state" || event.agent.id !== agentId) {
            return;
          }
          checkCurrentState();
        },
        { agentId, replayState: false },
      );

      checkCurrentState();
    });
  }

  async respondToPermission(
    agentId: string,
    requestId: string,
    response: AgentPermissionResponse,
  ): Promise<AgentPermissionResult | void> {
    const agent = this.#requireAgent(agentId);
    this.#assertGenericWorkAllowed(agent);
    agent.inFlightPermissionResponses.add(requestId);

    try {
      const result = await agent.session.respondToPermission(requestId, response);
      agent.pendingPermissions.delete(requestId);

      try {
        await this.refreshSessionState(agent);
      } catch {
        // Ignore refresh errors - state sync after permission approval is best effort.
      }

      this.touchUpdatedAt(agent);
      await this.persistSnapshot(agent);
      this.emitState(agent);

      const bufferedResolution = agent.bufferedPermissionResolutions.get(requestId);
      if (bufferedResolution) {
        agent.bufferedPermissionResolutions.delete(requestId);
        this.dispatchStream(agent.id, bufferedResolution, { timestamp: new Date().toISOString() });
      }

      return result;
    } finally {
      agent.inFlightPermissionResponses.delete(requestId);
      agent.bufferedPermissionResolutions.delete(requestId);
    }
  }

  hasUnsettledGoalWork(agentId: string): boolean {
    return this.#agents.get(agentId)?.session?.hasUnsettledGoalWork?.() === true;
  }

  async cancelAgentRun(
    agentId: string,
    intent: "stop" | "interrupt" = "stop",
  ): Promise<AgentRunCancellationResult> {
    const control = intent === "stop" ? this.advanceRecoveryControl(agentId) : null;
    const invalidation = control?.persisted.catch((error) => error) ?? Promise.resolve(undefined);
    const settlement = this.recoveryControls.get(agentId);
    if (control && settlement) settlement.control.revocation = control.persisted;
    const result = await this.cancelAgentRunWithControl(agentId, intent);
    const invalidationError = await invalidation;
    if (invalidationError)
      throw new Error("Stop was attempted but recovery ownership could not be durably revoked", {
        cause: invalidationError,
      });
    return result;
  }

  private async cancelAgentRunWithControl(
    agentId: string,
    intent: "stop" | "interrupt",
  ): Promise<AgentRunCancellationResult> {
    const settlement = this.recoveryControls.get(agentId);
    if (settlement) {
      settlement.control.canceled = true;
      const stopped = await this.waitWithTimeout({
        operation: settlement.done,
        timeoutMs: this.rescueTimeouts.interruptSessionMs,
      });
      return {
        status:
          stopped === "completed" && settlement.control.cleanupConfirmed ? "settled" : "refused",
      };
    }
    const canceledRecovery = this.cancelReservedQuotaRecovery(agentId);
    const handoff = this.sessionHandoffs.get(agentId);
    if (handoff) {
      handoff.canceled = true;
      const stopped = await this.waitWithTimeout({
        operation: handoff.done,
        timeoutMs: this.rescueTimeouts.interruptSessionMs,
      });
      if (
        stopped === "completed" &&
        this.#agents.get(agentId)?.session === handoff.source.session
      ) {
        try {
          await this.closeAgent(agentId);
          handoff.cleanupConfirmed = true;
        } catch {
          return { status: "refused" };
        }
      }
      if (stopped === "timed_out" || !handoff.cleanupConfirmed) return { status: "refused" };
      return { status: "settled" };
    }
    if (!this.#agents.get(agentId)?.session)
      return this.cancelUnloadedAgentRun(agentId, canceledRecovery);
    const result = await this.#runForegroundMutation(agentId, () => {
      this.#assertGenericWorkAllowed(this.#requireSessionAgent(agentId));
      return this.#cancelAgentRunNow(agentId, intent);
    });
    return canceledRecovery && result.status === "not_running" ? { status: "settled" } : result;
  }

  private async cancelUnloadedAgentRun(
    agentId: string,
    canceledRecovery: boolean,
  ): Promise<AgentRunCancellationResult> {
    const record = await this.registry?.get(agentId);
    if (!record && !this.#agents.has(agentId)) throw Error(`Agent ${agentId} not found`);
    const metadata = record?.persistence?.metadata;
    if (
      metadata?.runtimeCleanupUnconfirmed ||
      metadata?.runtimeSessionHandoffUnconfirmed ||
      metadata?.factoryNativeGoalUnsettled
    )
      return { status: "refused" };
    return { status: canceledRecovery ? "settled" : "not_running" };
  }

  async #cancelAgentRunNow(
    agentId: string,
    intent: "stop" | "interrupt",
  ): Promise<AgentRunCancellationResult> {
    const agent = this.#requireSessionAgent(agentId);
    if (intent === "stop" && agent.session.hasUnsettledGoalWork?.()) {
      // Interrupting a turn leaves native goal scheduling and queued input alive.
      // Close the runtime, retaining its durable chat, before acknowledging Stop.
      try {
        await this.closeAgent(agentId);
        return { status: "settled" };
      } catch {
        return { status: "refused" };
      }
    }
    const run =
      this.#runs.getRun(agentId) ??
      (agent.lifecycle === "running" ? this.#runs.trackAutonomousRun(agentId, null) : null);
    if (!run) {
      return { status: "not_running" };
    }

    if (run.kind === "foreground" && run.nativeStartup === "admission") {
      agent.pendingReplacement = false;
      this.#runs.settleForegroundRun(agentId, run.token);
      if (!agent.activeForegroundTurnId && !agent.activeTurnId) {
        agent.lifecycle = "idle";
        this.emitState(agent);
      }
      return { status: "settled" };
    }

    const interruptAcknowledged = await this.#interruptSession(agent.session, agentId);
    const settlement = await this.waitWithTimeout({
      operation: run.settledPromise,
      timeoutMs: interruptAcknowledged
        ? INTERRUPT_SESSION_TIMEOUT_MS
        : this.rescueTimeouts.interruptSessionMs,
    });

    if (!interruptAcknowledged) {
      return { status: settlement === "completed" ? "settled" : "refused" };
    }

    if (settlement === "timed_out" && run.turnId) {
      this.logger.warn(
        { agentId, turnId: run.turnId, kind: run.kind },
        "cancelAgentRun: acknowledged turn still active after timeout, force-canceling",
      );
      await this.dispatchSessionEvent(agent, {
        type: "turn_canceled",
        provider: agent.provider,
        reason: "interrupted",
        turnId: run.turnId,
      });
      await run.settledPromise;
    } else if (settlement === "timed_out" && run.kind === "autonomous") {
      this.logger.warn(
        { agentId, kind: run.kind },
        "cancelAgentRun: acknowledged turn still active after timeout, force-canceling",
      );
      await this.dispatchSessionEvent(agent, {
        type: "turn_canceled",
        provider: agent.provider,
        reason: "interrupted",
      });
    }

    if (agent.pendingPermissions.size > 0) {
      this.resolvePendingPermissionsForAgent(agent, agent.provider, undefined, "Interrupted");
      this.touchUpdatedAt(agent);
      this.emitState(agent);
    }
    return { status: "settled" };
  }

  private async cancelAgentRunBefore(
    agentId: string,
    action: "reload" | "replace" | "rewind",
  ): Promise<void> {
    // Replacement, reload and rewind own the following session mutation.
    const result = await this.cancelAgentRun(agentId, "interrupt");
    if (result.status === "refused") {
      throw new AgentRunCancellationError(agentId, action);
    }
  }

  async #interruptSession(
    session: AgentSession,
    agentId: string,
    factorySessionToken?: object,
  ): Promise<boolean> {
    try {
      const result = await this.waitWithTimeout({
        operation: session.interrupt(factorySessionToken),
        timeoutMs: this.rescueTimeouts.interruptSessionMs,
        onLateError: (error) => {
          this.logger.warn(
            { err: error, agentId },
            "Session interrupt failed after timeout during cancel",
          );
        },
      });

      if (result === "timed_out") {
        this.logger.warn(
          { agentId, timeoutMs: this.rescueTimeouts.interruptSessionMs },
          "Timed out interrupting session during cancel",
        );
        return false;
      }
      return true;
    } catch (error) {
      this.logger.error({ err: error, agentId }, "Failed to interrupt session");
      return false;
    }
  }

  getPendingPermissions(agentId: string): AgentPermissionRequest[] {
    const agent = this.#requireSessionAgent(agentId);
    return Array.from(agent.pendingPermissions.values());
  }

  private peekPendingPermission(agent: ManagedAgent): AgentPermissionRequest | null {
    const iterator = agent.pendingPermissions.values().next();
    return iterator.done ? null : iterator.value;
  }

  /**
   * Hydrates the timeline from provider history if the agent's durable
   * timeline is empty (e.g., imported agents that have provider history
   * on disk but no persisted timeline rows). No-ops if already hydrated.
   */
  async hydrateTimelineFromProvider(
    agentId: string,
    options?: HydrateTimelineOptions,
  ): Promise<void> {
    const agent = this.#requireSessionAgent(agentId);
    await this.hydrateTimelineFromLegacyProviderHistory(agent, options);
  }

  async rewind(agentId: string, messageId: string, mode: RewindMode): Promise<void> {
    const agent = this.#requireSessionAgent(agentId);
    this.#assertGenericWorkAllowed(agent);
    const submittedRow = this.timelineStore
      .getRows(agentId)
      .find(
        (row) =>
          row.item.type === "user_message" &&
          row.item.messageId === messageId &&
          row.item.clientMessageId === messageId,
      );
    if (submittedRow && !submittedRow.providerMessageId) {
      throw new Error("Cannot rewind before the provider acknowledges the submitted prompt");
    }
    const providerMessageId = submittedRow?.providerMessageId ?? messageId;

    if (this.hasInFlightRun(agentId)) {
      await this.cancelAgentRunBefore(agentId, "rewind");
    }

    const lock = this.#runs.createPendingRun(agentId);
    try {
      this.logger.info(
        { agentId, provider: agent.provider, messageId, mode },
        "agent.rewind.start",
      );
      await invokeRewindCapability(agent.session, { messageId: providerMessageId, mode });
      if (mode !== "files") {
        await this.hydrateTimelineFromProvider(agentId, { force: true, broadcast: true });
      }
      await this.refreshRuntimeInfo(agent);
      await this.persistSnapshot(agent);
      this.logger.info(
        { agentId, provider: agent.provider, messageId, mode },
        "agent.rewind.complete",
      );
    } catch (error) {
      this.logger.warn(
        { err: error, agentId, provider: agent.provider, messageId, mode },
        "agent.rewind.failed",
      );
      throw error;
    } finally {
      this.#runs.settleForegroundRun(agentId, lock.token);
    }
  }

  async deleteCommittedTimeline(agentId: string): Promise<void> {
    if (!this.durableTimelineStore) {
      return;
    }
    await this.durableTimelineBuffer?.discard(agentId);
    await this.durableTimelineStore.deleteAgent(agentId);
  }

  async deleteAgentState(agentId: string): Promise<void> {
    this.discardRetainedAgentState(agentId);
    await this.deleteCommittedTimeline(agentId);
  }

  async getLastAssistantMessage(agentId: string): Promise<string | null> {
    const agent = this.#agents.get(agentId);
    if (!agent) {
      return null;
    }

    const segment = await this.getLastAssistantMessageSegmentFromStores(agentId);
    const fromCurrentTurn = this.machineResultTextSkippingSystemError(agent.provider, segment);
    if (fromCurrentTurn !== null) {
      return fromCurrentTurn;
    }
    if (!segment) {
      return null;
    }

    const previous = await this.getLastAssistantMessageSegmentFromStores(agentId, {
      beforeSeq: segment.firstSeq,
    });
    if (!previous || previous.hasTrailingUserBoundary) {
      return this.machineResultText(agent.provider, segment);
    }
    return (
      this.machineResultTextSkippingSystemError(agent.provider, previous) ??
      this.machineResultText(agent.provider, segment)
    );
  }

  private machineResultText(
    provider: AgentProvider,
    segment: LastLogicalAssistantSegment | null,
  ): string | null {
    const text = provider === "codex" ? projectCodexMachineResult(segment) : segment?.text;
    return text ?? null;
  }

  private machineResultTextSkippingSystemError(
    provider: AgentProvider,
    segment: LastLogicalAssistantSegment | null,
  ): string | null {
    if (!segment) {
      return null;
    }
    const keptParts = segment.parts.filter((part) => !isSystemErrorAssistantText(part.text));
    if (keptParts.length === 0) {
      return null;
    }
    return this.machineResultText(provider, {
      ...segment,
      text: keptParts.map((part) => part.text).join(""),
      parts: keptParts,
      firstSeq: keptParts[0]!.seq,
      lastSeq: keptParts.at(-1)!.seq,
    });
  }

  private getLastAssistantMessageSegmentFromTimeline(
    timeline: readonly AgentTimelineItem[],
  ): LastLogicalAssistantSegment | null {
    return projectLastLogicalAssistantSegment(timeline);
  }

  private async getLastAssistantMessageSegmentFromStores(
    agentId: string,
    options?: { beforeSeq?: number },
  ): Promise<LastLogicalAssistantSegment | null> {
    const liveSegment = this.timelineStore.getLastLogicalAssistantSegment(agentId, options);
    if (!this.durableTimelineStore) {
      return liveSegment;
    }

    if (!liveSegment) {
      return await this.durableTimelineStore.getLastLogicalAssistantSegment(agentId, options);
    }

    if (!liveSegment.startsAtBeginning) {
      return liveSegment;
    }

    return await this.stitchDurableAssistantPrefix(agentId, liveSegment, this.durableTimelineStore);
  }

  private async stitchDurableAssistantPrefix(
    agentId: string,
    liveSegment: LastLogicalAssistantSegment,
    durableTimelineStore: AgentTimelineStore,
  ): Promise<LastLogicalAssistantSegment> {
    const durableSegment = await durableTimelineStore.getLastLogicalAssistantSegment(agentId, {
      beforeSeq: liveSegment.firstSeq,
    });
    const lastDurableItem = await durableTimelineStore.getLastItem(agentId, {
      beforeSeq: liveSegment.firstSeq,
    });
    return stitchLastLogicalAssistantSegments({
      durable: durableSegment,
      live: liveSegment,
      durableTailIsAssistant: lastDurableItem?.type === "assistant_message",
    });
  }

  private async getLastItemFromStores(agentId: string): Promise<AgentTimelineItem | null> {
    const lastLiveItem = this.timelineStore.getLastItem(agentId);
    if (lastLiveItem) {
      return lastLiveItem;
    }
    if (!this.durableTimelineStore) {
      return null;
    }
    return await this.durableTimelineStore.getLastItem(agentId);
  }

  private waitResult(input: {
    agentId: string;
    status: AgentLifecycleStatus;
    permission: AgentPermissionRequest | null;
    lastMessage: string | null;
  }): WaitForAgentResult {
    const settled = this.#agents.get(input.agentId)?.lastSettledTurn;
    const result: WaitForAgentResult = {
      status: input.status,
      permission: input.permission,
      lastMessage: input.lastMessage,
    };
    if (settled?.outcome === "canceled") {
      result.canceled = { turnId: settled.turnId };
    }
    return result;
  }

  async waitForAgentEvent(
    agentId: string,
    options?: WaitForAgentOptions,
  ): Promise<WaitForAgentResult> {
    const snapshot = this.getAgent(agentId);
    if (!snapshot) {
      throw new Error(`Agent ${agentId} not found`);
    }

    const pendingForegroundRun = this.#runs.getPendingRun(agentId);
    const hasForegroundTurn =
      Boolean(snapshot.activeForegroundTurnId) || Boolean(pendingForegroundRun);

    const immediatePermission = this.peekPendingPermission(snapshot);
    if (immediatePermission) {
      return this.waitResult({
        agentId,
        status: snapshot.lifecycle,
        permission: immediatePermission,
        lastMessage: await this.getLastAssistantMessage(agentId),
      });
    }

    const initialStatus = snapshot.lifecycle;
    const initialBusy = isAgentBusy(initialStatus) || hasForegroundTurn;
    const waitForActive = options?.waitForActive ?? false;
    if (!waitForActive && !initialBusy) {
      return this.waitResult({
        agentId,
        status: initialStatus,
        permission: null,
        lastMessage: await this.getLastAssistantMessage(agentId),
      });
    }
    if (waitForActive && !initialBusy && !hasForegroundTurn) {
      return this.waitResult({
        agentId,
        status: initialStatus,
        permission: null,
        lastMessage: await this.getLastAssistantMessage(agentId),
      });
    }

    if (options?.signal?.aborted) {
      throw createAbortError(options.signal, "wait_for_agent aborted");
    }

    return await new Promise<WaitForAgentResult>((resolvePromise, reject) => {
      // Bug #1 Fix: Check abort signal AGAIN inside Promise constructor
      // to avoid race condition between pre-Promise check and abort listener registration
      if (options?.signal?.aborted) {
        reject(createAbortError(options.signal, "wait_for_agent aborted"));
        return;
      }

      let currentStatus: AgentLifecycleStatus = initialStatus;
      let hasStarted =
        isAgentBusy(initialStatus) ||
        Boolean(snapshot.activeForegroundTurnId) ||
        Boolean(pendingForegroundRun?.started);
      let terminalStatusOverride: AgentLifecycleStatus | null = null;
      let finished = false;

      // Bug #3 Fix: Declare unsubscribe and abortHandler upfront so cleanup can reference them
      let unsubscribe: (() => void) | null = null;
      let abortHandler: (() => void) | null = null;

      const cleanup = () => {
        // Clean up subscription
        if (unsubscribe) {
          try {
            unsubscribe();
          } catch {
            // ignore cleanup errors
          }
          unsubscribe = null;
        }

        // Clean up abort listener
        if (abortHandler && options?.signal) {
          try {
            options.signal.removeEventListener("abort", abortHandler);
          } catch {
            // ignore cleanup errors
          }
          abortHandler = null;
        }
      };

      const finish = (permission: AgentPermissionRequest | null) => {
        if (finished) {
          return;
        }
        finished = true;
        cleanup();
        void this.getLastAssistantMessage(agentId)
          .then((lastMessage) => {
            resolvePromise(
              this.waitResult({
                agentId,
                status: currentStatus,
                permission,
                lastMessage,
              }),
            );
            return;
          })
          .catch(reject);
      };

      // Bug #3 Fix: Set up abort handler BEFORE subscription
      // to ensure cleanup handlers exist before callback can fire
      if (options?.signal) {
        abortHandler = () => {
          cleanup();
          reject(createAbortError(options.signal, "wait_for_agent aborted"));
        };
        options.signal.addEventListener("abort", abortHandler, { once: true });
      }

      // Bug #3 Fix: Now subscribe with cleanup handlers already in place
      // This prevents race condition if callback fires synchronously with replayState: true
      unsubscribe = this.subscribe(
        (event) => {
          if (event.type === "agent_state") {
            currentStatus = event.agent.lifecycle;
            const pending = this.peekPendingPermission(event.agent);
            if (pending) {
              finish(pending);
              return;
            }
            if (isAgentBusy(event.agent.lifecycle)) {
              hasStarted = true;
              return;
            }
            if (!waitForActive || hasStarted) {
              if (terminalStatusOverride && event.agent.lifecycle !== "idle") {
                currentStatus = terminalStatusOverride;
              }
              finish(null);
            }
            return;
          }

          if (event.type === "agent_stream") {
            if (event.event.type === "permission_requested") {
              finish(event.event.request);
              return;
            }
            if (event.event.type === "turn_failed") {
              hasStarted = true;
              terminalStatusOverride = "error";
              return;
            }
            if (event.event.type === "turn_completed") {
              hasStarted = true;
              terminalStatusOverride = null;
            }
            if (event.event.type === "turn_canceled") {
              hasStarted = true;
            }
          }
        },
        { agentId, replayState: true },
      );
    });
  }

  async #registerSession(
    session: AgentSession,
    config: AgentSessionConfig,
    agentId: string,
    options?: {
      origin?: StoredAgentRecord["origin"];
      recoveryContextComplete?: StoredAgentRecord["recoveryContextComplete"];
      createdAt?: Date;
      updatedAt?: Date;
      lastUserMessageAt?: Date | null;
      labels?: Record<string, string>;
      timeline?: AgentTimelineItem[];
      timelineRows?: AgentTimelineRow[];
      timelineNextSeq?: number;
      persistence?: AgentPersistenceHandle;
      historyPrimed?: boolean;
      lastUsage?: AgentUsage;
      lastError?: string;
      attention?: AttentionState;
      initialTitle?: string | null;
      publishWhenReady?: boolean;
      creationAdmission?: () => void;
      workspaceId?: string;
      owner?: AgentOwner;
    },
  ): Promise<ManagedAgent> {
    let registered = false;
    const assertCreation = options?.creationAdmission ?? (() => undefined);
    try {
      this.assertAcceptingAgentRegistrations();
      const resolvedAgentId = validateAgentId(agentId, "registerSession");
      if (this.#agents.has(resolvedAgentId)) {
        throw new Error(`Agent with id ${resolvedAgentId} already exists`);
      }
      const initialPersistedTitle = await this.resolveInitialPersistedTitle(
        resolvedAgentId,
        config,
        options?.initialTitle ?? null,
      );
      assertCreation();

      const now = new Date();
      const { durableHistoryComplete } = await this.initializeAgentTimelineForRegister({
        agentId: resolvedAgentId,
        now,
        options,
      });
      assertCreation();

      const managed = this.buildManagedAgentForRegister({
        resolvedAgentId,
        session,
        config,
        now,
        options,
      });

      if (managed.historyPrimed && !durableHistoryComplete) {
        await this.commitCompleteHistorySnapshot(resolvedAgentId);
      }
      this.assertAcceptingAgentRegistrations();
      if (config.providerOptions?.factorySessionGoal !== undefined) {
        const owner = config.providerOptions.factoryGoalOwner;
        if (typeof owner !== "string" || !owner.startsWith("plugin:"))
          throw new Error("Factory session goal owner is missing");
        this.#factoryGoalOwnership.set(resolvedAgentId, {
          owner,
          goal: structuredClone(config.providerOptions.factorySessionGoal),
        });
      }
      this.#agents.set(resolvedAgentId, managed);
      if (config.providerOptions?.factorySessionGoal !== undefined)
        this.#factorySessionsInitializing.add(resolvedAgentId);
      registered = true;
      // Initialize previousStatus to track transitions
      this.previousStatuses.set(resolvedAgentId, managed.lifecycle);
      await this.refreshRuntimeInfo(managed, { emit: false });
      assertCreation();
      this.assertAgentRegistrationActive(managed);
      await this.persistSnapshot(managed, {
        title: initialPersistedTitle,
      });
      assertCreation();
      this.assertAgentRegistrationActive(managed);
      if (!options?.publishWhenReady) {
        this.emitState(managed, { persist: false });
      }

      await this.refreshSessionState(managed, { emit: false });
      assertCreation();
      this.assertAgentRegistrationActive(managed);
      managed.lifecycle = "idle";
      this.touchUpdatedAt(managed);
      await this.persistSnapshot(managed);
      assertCreation();
      this.assertAgentRegistrationActive(managed);
      this.emitState(managed, { persist: false });
      this.subscribeToSession(managed);
      this.#factorySessionsInitializing.delete(resolvedAgentId);
      return { ...managed };
    } catch (error) {
      if (config.providerOptions?.factorySessionGoal !== undefined) {
        return await this.#failFactoryRegistration(session, agentId);
      }
      if (!registered) {
        await this.closeUnregisteredSession(session);
      }
      throw error;
    }
  }

  async #failFactoryRegistration(session: AgentSession, agentId: string): Promise<never> {
    if (session.failFactoryGoalSetup)
      return await session.failFactoryGoalSetup(this.#factorySessionTokens.get(agentId));
    throw new Error(
      "[PI_FACTORY_GOAL_CLEANUP_UNCONFIRMED] Factory session registration failed and process cleanup could not be confirmed.",
    );
  }

  private assertAcceptingAgentRegistrations(): void {
    if (!this.acceptingAgentRegistrations) {
      throw new AgentManagerShuttingDownError();
    }
  }

  private assertAgentRegistrationActive(agent: ActiveManagedAgent): void {
    if (!this.acceptingAgentRegistrations || this.#agents.get(agent.id) !== agent) {
      throw new AgentManagerShuttingDownError();
    }
  }

  private async closeUnregisteredSession(session: AgentSession): Promise<void> {
    try {
      await session.close();
    } catch (error) {
      this.logger.warn({ err: error }, "Failed to close unregistered agent session");
    }
  }

  private async requireExternalMcpSupport(
    session: AgentSession,
    storedConfig: AgentSessionConfig,
  ): Promise<void> {
    if (
      Object.keys(storedConfig.mcpServers ?? {}).length === 0 ||
      session.capabilities.supportsMcpServers === true
    ) {
      return;
    }
    await this.closeUnregisteredSession(session);
    throw new Error(`Provider '${storedConfig.provider}' does not support MCP servers`);
  }

  private async initializeAgentTimelineForRegister(params: {
    agentId: string;
    now: Date;
    options:
      | {
          timeline?: AgentTimelineItem[];
          timelineRows?: AgentTimelineRow[];
          timelineNextSeq?: number;
          persistence?: AgentPersistenceHandle;
          createdAt?: Date;
          updatedAt?: Date;
        }
      | undefined;
  }): Promise<{ durableHistoryComplete: boolean }> {
    const { agentId, now, options } = params;
    const timelineAlreadyPrimed = this.timelineStore.has(agentId);
    const explicitTimelineSeed = buildExplicitTimelineSeedForRegister(now, options);
    const shouldSeedFromDurable =
      !explicitTimelineSeed &&
      !this.timelineStore.has(agentId) &&
      this.durableTimelineStore !== undefined;
    const durableTimelineSeed = shouldSeedFromDurable
      ? await this.loadCommittedTimelineSeed(agentId, now)
      : null;
    const durableHistoryComplete =
      timelineAlreadyPrimed || durableTimelineSeed?.historyComplete === true;
    const timelineSeed = explicitTimelineSeed ?? durableTimelineSeed;
    if (timelineSeed || !this.timelineStore.has(agentId)) {
      this.timelineStore.initialize(agentId, timelineSeed ?? { timestamp: now.toISOString() });
    }
    if (options?.timelineRows?.length) {
      this.enqueueDurableTimelineBulkInsert(agentId, options.timelineRows);
    }
    return { durableHistoryComplete };
  }

  private buildManagedAgentForRegister(params: {
    resolvedAgentId: string;
    session: AgentSession;
    config: AgentSessionConfig;
    now: Date;
    options:
      | {
          origin?: StoredAgentRecord["origin"];
          recoveryContextComplete?: StoredAgentRecord["recoveryContextComplete"];
          createdAt?: Date;
          updatedAt?: Date;
          lastUserMessageAt?: Date | null;
          labels?: Record<string, string>;
          historyPrimed?: boolean;
          lastUsage?: AgentUsage;
          lastError?: string;
          attention?: AttentionState;
          persistence?: AgentPersistenceHandle;
          workspaceId?: string;
          owner?: AgentOwner;
        }
      | undefined;
  }): ActiveManagedAgent {
    const { resolvedAgentId, session, config, now, options } = params;
    const recoveryMetadata = options ?? {};
    return {
      id: resolvedAgentId,
      origin: recoveryMetadata.origin,
      recoveryContextComplete: recoveryMetadata.recoveryContextComplete,
      provider: config.provider,
      cwd: config.cwd,
      workspaceId: options?.workspaceId,
      owner: options?.owner,
      session,
      capabilities: session.capabilities,
      config,
      runtimeInfo: undefined,
      lifecycle: "initializing",
      createdAt: options?.createdAt ?? now,
      updatedAt: options?.updatedAt ?? now,
      availableModes: [],
      currentModeId: null,
      pendingPermissions: new Map<string, AgentPermissionRequest>(),
      bufferedPermissionResolutions: new Map(),
      inFlightPermissionResponses: new Set(),
      pendingReplacement: false,
      activeForegroundTurnId: null,
      activeTurnId: null,
      activeTurnStartedAt: null,
      foregroundTurnWaiters: new Set<ForegroundTurnWaiter>(),
      finalizedForegroundTurnIds: new Set<string>(),
      unsubscribeSession: null,
      persistence: attachPersistenceCwd(
        options?.persistence ?? session.describePersistence(),
        config.cwd,
      ),
      historyPrimed: options?.historyPrimed ?? false,
      lastUserMessageAt: options?.lastUserMessageAt ?? null,
      lastUsage: options?.lastUsage,
      lastError: options?.lastError,
      attention: resolveInitialAttention(options?.attention),
      internal: config.internal ?? false,
      labels: options?.labels ?? {},
    } as ActiveManagedAgent;
  }

  private async loadCommittedTimelineSeed(
    agentId: string,
    now: Date,
  ): Promise<SeedAgentTimelineOptions & { historyComplete?: boolean }> {
    if (!this.durableTimelineStore) {
      return { timestamp: now.toISOString() };
    }

    const snapshot = await this.durableTimelineStore.getCommittedSnapshot(agentId);
    const rows = snapshot.rows;
    return {
      rows,
      nextSeq: rows.length > 0 ? rows[rows.length - 1]!.seq + 1 : 1,
      timestamp: now.toISOString(),
      historyComplete: snapshot.historyComplete,
    };
  }

  private prepareAgentForClosure(
    agent: LiveManagedAgent,
    cancelReason: string,
  ): { closedAgent: ManagedAgentClosed; unsubscribeErrors: unknown[] } {
    this.agentStreamCoalescer.flushAndDiscard(agent.id);
    this.#agents.delete(agent.id);
    this.previousStatuses.delete(agent.id);
    const unsubscribeErrors: unknown[] = [];
    if (agent.unsubscribeSession) {
      try {
        agent.unsubscribeSession();
      } catch (error) {
        unsubscribeErrors.push(error);
      } finally {
        agent.unsubscribeSession = null;
      }
    }
    this.#runs.cancelWaiters(agent, (turnId) => ({
      type: "turn_canceled",
      provider: agent.provider,
      reason: cancelReason,
      turnId,
    }));
    this.#runs.clearAgentRun(agent.id);
    return {
      closedAgent: {
        ...agent,
        lifecycle: "closed",
        session: null,
        activeForegroundTurnId: null,
        activeTurnId: null,
        activeTurnStartedAt: null,
        pendingPermissions: new Map(),
        bufferedPermissionResolutions: new Map(),
        inFlightPermissionResponses: new Set(),
        pendingReplacement: false,
        foregroundTurnWaiters: new Set(),
        finalizedForegroundTurnIds: new Set(),
        unsubscribeSession: null,
      },
      unsubscribeErrors,
    };
  }

  private throwLifecycleFailures(errorGroups: readonly unknown[][], message: string): void {
    const failures = errorGroups.flat();
    if (failures.length === 1) {
      throw failures[0];
    }
    if (failures.length > 1) {
      throw new AggregateError(failures, message);
    }
  }

  private discardRetainedAgentState(agentId: string): void {
    this.timelineStore.delete(agentId);
    for (const event of this.providerSubagents.deleteParent(agentId)) {
      this.dispatch({ type: "provider_subagent", event });
    }
  }

  private emitClosedAgent(agent: ManagedAgentClosed, options?: { persist?: boolean }): void {
    this.emitState(agent, options);
  }
  private subscribeToSession(agent: ActiveManagedAgent): void {
    if (agent.unsubscribeSession) {
      return;
    }
    const agentId = agent.id;
    const unsubscribe = agent.session.subscribe((event: AgentStreamEvent) => {
      this.enqueueSessionEvent(agentId, event);
    });
    const unsubscribePersistence = agent.session.subscribePersistence?.(() => {
      if (this.#agents.get(agentId) !== agent) return;
      const handle = agent.session.describePersistence();
      if (!handle) return;
      agent.persistence = attachPersistenceCwd(handle, agent.cwd);
      // Ownership bookkeeping must survive a quiet runtime's crash without
      // becoming conversation activity or generating attention/stream events.
      this.enqueueBackgroundPersist(agent);
    });
    agent.unsubscribeSession = () => {
      try {
        unsubscribe();
      } finally {
        unsubscribePersistence?.();
      }
    };
  }

  private enqueueSessionEvent(agentId: string, event: AgentStreamEvent): void {
    this.logger.trace(
      {
        agentId,
        provider: event.provider,
        sessionId: this.#agents.get(agentId)?.persistence?.sessionId ?? undefined,
        turnId: getAgentStreamEventTurnId(event),
        event,
      },
      "agent.manager.enqueue",
    );
    const steerBarrier = this.steerEventBarriers.get(agentId);
    if (steerBarrier) {
      steerBarrier.events.push(event);
      return;
    }
    const pendingRun = this.#runs.getPendingRun(agentId);
    if (pendingRun && !pendingRun.started) {
      pendingRun.stagedEvents.push(event);
      return;
    }
    const previous = this.sessionEventTails.get(agentId) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        const current = this.#agents.get(agentId);
        if (!current) {
          return;
        }
        if (current.session == null) {
          return;
        }
        this.logger.trace(
          {
            agentId,
            provider: event.provider,
            sessionId: current.persistence?.sessionId ?? undefined,
            turnId: getAgentStreamEventTurnId(event),
            event,
          },
          "agent.manager.dequeue",
        );
        await this.dispatchSessionEvent(current, event);
        return;
      })
      .catch((err) => {
        this.logger.error(
          { err, agentId, eventType: event.type },
          "Failed to process session event",
        );
      });

    this.sessionEventTails.set(agentId, next);
    this.trackBackgroundTask(next);
    void next.finally(() => {
      if (this.sessionEventTails.get(agentId) === next) {
        this.sessionEventTails.delete(agentId);
      }
    });
  }

  /**
   * Provider mutations may synchronously emit config events that are processed through the
   * asynchronous session queue. Apply those events before committing the mutation's explicit
   * manager state so call order remains authoritative.
   */
  private async drainSessionEvents(agentId: string): Promise<void> {
    while (true) {
      const tail = this.sessionEventTails.get(agentId);
      if (!tail) {
        return;
      }
      await tail;
      if (this.sessionEventTails.get(agentId) === tail) {
        return;
      }
    }
  }

  private async dispatchSessionEvent(
    agent: ActiveManagedAgent,
    event: AgentStreamEvent,
  ): Promise<void> {
    if (event.type === "provider_subagent") {
      const update = this.providerSubagents.apply(agent.id, event.provider, event.event);
      this.dispatch({ type: "provider_subagent", event: update });
      return;
    }
    const turnId = getAgentStreamEventTurnId(event);
    const matchingWaiters = this.#runs.getMatchingWaiters(agent, turnId);
    this.logger.trace(
      {
        agentId: agent.id,
        provider: event.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId,
        matchingWaiterCount: matchingWaiters.length,
        event,
      },
      "agent.manager.dispatch_session_event",
    );

    const shouldNotifyWaiters = await this.handleStreamEvent(agent, event);

    if (!shouldNotifyWaiters) {
      return;
    }

    this.#runs.notifyWaiters(matchingWaiters, event, {
      terminal: isTurnTerminalEvent(event),
    });
    this.logger.trace(
      {
        agentId: agent.id,
        provider: event.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId,
        notifiedWaiterCount: matchingWaiters.length,
        terminal: isTurnTerminalEvent(event),
        event,
      },
      "agent.manager.notify_waiters",
    );
  }

  private async resolveInitialPersistedTitle(
    agentId: string,
    config: AgentSessionConfig,
    fallbackTitle: string | null,
  ): Promise<string | null> {
    const existing = await this.registry?.get(agentId);
    if (existing) {
      return existing.title ?? null;
    }
    const explicitTitle =
      typeof config.title === "string" && config.title.trim().length > 0
        ? config.title.trim()
        : null;
    return explicitTitle ?? fallbackTitle;
  }

  private async persistSnapshot(
    agent: ManagedAgent,
    options?: { title?: string | null; internal?: boolean },
  ): Promise<void> {
    if (!this.registry) {
      return;
    }
    // Don't persist internal agents - they're ephemeral system tasks
    if (agent.internal) {
      return;
    }
    await this.registry.applySnapshot(agent, options);
  }

  private requireRegistry(): AgentStorage {
    if (!this.registry) {
      throw new Error("Agent storage unavailable");
    }
    return this.registry;
  }

  private async refreshSessionState(
    agent: ActiveManagedAgent,
    options?: { emit?: boolean },
  ): Promise<void> {
    try {
      const modes = await agent.session.getAvailableModes();
      agent.availableModes = modes;
    } catch {
      agent.availableModes = [];
    }

    try {
      agent.currentModeId = await agent.session.getCurrentMode();
    } catch {
      agent.currentModeId = null;
    }

    try {
      const pending = agent.session.getPendingPermissions();
      agent.pendingPermissions = new Map(pending.map((request) => [request.id, request]));
    } catch {
      agent.pendingPermissions.clear();
    }

    this.syncFeaturesFromSession(agent);
    await this.refreshRuntimeInfo(agent, options);
  }

  private async refreshRuntimeInfo(
    agent: ActiveManagedAgent,
    options?: { emit?: boolean },
  ): Promise<void> {
    try {
      const newInfo = await agent.session.getRuntimeInfo();
      const changed =
        newInfo.model !== agent.runtimeInfo?.model ||
        newInfo.thinkingOptionId !== agent.runtimeInfo?.thinkingOptionId ||
        newInfo.sessionId !== agent.runtimeInfo?.sessionId ||
        newInfo.modeId !== agent.runtimeInfo?.modeId;
      agent.runtimeInfo = newInfo;
      if (!agent.persistence && newInfo.sessionId) {
        agent.persistence = attachPersistenceCwd(
          { provider: agent.provider, sessionId: newInfo.sessionId },
          agent.cwd,
        );
      }
      // Emit state if runtimeInfo changed so clients get the updated model
      if (changed && options?.emit !== false) {
        this.emitState(agent);
      }
    } catch {
      // Keep existing runtimeInfo if refresh fails.
    }
  }

  private async hydrateTimelineFromLegacyProviderHistory(
    agent: ActiveManagedAgent,
    options?: HydrateTimelineOptions,
  ): Promise<void> {
    if (agent.historyPrimed && !options?.force) {
      return;
    }

    const broadcast = options?.broadcast ?? false;

    if (options?.force) {
      await this.forceHydrateTimelineFromLegacyProviderHistory(
        agent,
        typeof broadcast === "function" ? broadcast() : broadcast,
      );
      return;
    }

    await this.primeTimelineFromLegacyProviderHistory(agent, broadcast);
  }

  private async forceHydrateTimelineFromLegacyProviderHistory(
    agent: ActiveManagedAgent,
    broadcast: boolean,
  ): Promise<void> {
    const historyEvents: Extract<AgentStreamEvent, { type: "timeline" }>[] = [];
    const providerSubagentEvents: Extract<AgentStreamEvent, { type: "provider_subagent" }>[] = [];
    for await (const rawEvent of agent.session.streamHistory()) {
      const event = normalizeProviderStreamEvent(rawEvent);
      if (event.type === "timeline") {
        if (event.item.type === "user_message" && isSystemInjectedEnvelope(event.item.text)) {
          continue;
        }
        historyEvents.push(event);
      } else if (event.type === "provider_subagent") {
        providerSubagentEvents.push(event);
      }
    }

    const reconciledRows = reconcileProviderHistory(
      this.timelineStore.getRows(agent.id),
      historyEvents.map((event) => ({ item: event.item, timestamp: event.timestamp })),
      { mode: "force" },
    );
    this.agentStreamCoalescer.flushAndDiscard(agent.id);
    await this.durableTimelineBuffer?.flush(agent.id);
    await this.deleteCommittedTimeline(agent.id);
    this.timelineStore.delete(agent.id);
    this.timelineStore.initialize(agent.id, { rows: reconciledRows });
    agent.historyPrimed = false;

    for (const event of this.providerSubagents.deleteParent(agent.id)) {
      if (broadcast) {
        this.dispatch({ type: "provider_subagent", event });
      }
    }
    for (const event of providerSubagentEvents) {
      const update = this.providerSubagents.apply(agent.id, event.provider, event.event);
      if (broadcast) {
        this.dispatch({ type: "provider_subagent", event: update });
      }
    }
    if (broadcast) {
      this.dispatchReconciledTimelineRows(agent, reconciledRows);
    }
    await this.commitCompleteHistorySnapshot(agent.id);
    agent.historyPrimed = true;
    this.touchUpdatedAt(agent);
    this.emitState(agent);
  }

  private async primeTimelineFromLegacyProviderHistory(
    agent: ActiveManagedAgent,
    broadcast: boolean | (() => boolean),
  ): Promise<void> {
    const deferredBroadcast = typeof broadcast === "function";
    let timelineRows: AgentTimelineRow[] = [];
    const providerSubagentEvents: AgentManagerEvent[] = [];
    const historyEvents: Extract<AgentStreamEvent, { type: "timeline" }>[] = [];
    agent.historyPrimed = false;
    try {
      for await (const rawEvent of agent.session.streamHistory()) {
        const event = normalizeProviderStreamEvent(rawEvent);
        if (event.type === "provider_subagent") {
          const update = this.providerSubagents.apply(agent.id, event.provider, event.event);
          const managerEvent: AgentManagerEvent = { type: "provider_subagent", event: update };
          if (deferredBroadcast) {
            providerSubagentEvents.push(managerEvent);
          } else if (broadcast) {
            this.dispatch(managerEvent);
          }
          continue;
        }
        if (event.type !== "timeline") {
          continue;
        }
        if (event.item.type === "user_message" && isSystemInjectedEnvelope(event.item.text)) {
          continue;
        }
        historyEvents.push(event);
      }

      const reconciledRows = reconcileProviderHistory(
        this.timelineStore.getRows(agent.id),
        historyEvents.map((event) => ({ item: event.item, timestamp: event.timestamp })),
      );
      this.timelineStore.initialize(agent.id, { rows: reconciledRows });
      if (deferredBroadcast) {
        timelineRows = reconciledRows;
      } else if (broadcast) {
        this.dispatchReconciledTimelineRows(agent, reconciledRows);
      }
      await this.commitCompleteHistorySnapshot(agent.id);
      agent.historyPrimed = true;
    } catch (error) {
      this.logger.warn(
        { err: error, agentId: agent.id },
        "Failed to commit provider history snapshot",
      );
      throw error;
    }

    if (typeof broadcast !== "function" || !broadcast()) {
      return;
    }
    for (const event of providerSubagentEvents) {
      this.dispatch(event);
    }
    this.dispatchReconciledTimelineRows(agent, timelineRows);
  }

  private dispatchReconciledTimelineRows(
    agent: ActiveManagedAgent,
    rows: readonly AgentTimelineRow[],
  ): void {
    const epoch = this.timelineStore.getEpoch(agent.id);
    for (const row of rows) {
      this.dispatchStream(
        agent.id,
        {
          type: "timeline",
          provider: agent.provider,
          item: row.item,
          ...(row.turnId ? { turnId: row.turnId } : {}),
          timestamp: row.timestamp,
        },
        {
          seq: row.seq,
          epoch,
          timestamp: row.timestamp,
        },
      );
    }
  }

  private async commitCompleteHistorySnapshot(agentId: string): Promise<void> {
    if (!this.durableTimelineStore) return;
    await this.durableTimelineBuffer?.flush(agentId);
    await this.durableTimelineStore.replaceCommittedSnapshot(agentId, {
      rows: this.timelineStore.getRows(agentId),
      historyComplete: true,
    });
  }

  private notifyForegroundTurnWaiters(agentId: string, event: AgentStreamEvent): void {
    const turnId = getAgentStreamEventTurnId(event);
    if (turnId == null) {
      return;
    }

    const agent = this.#agents.get(agentId);
    if (!agent) {
      return;
    }

    this.#runs.notifyAgentWaiters(agent, event);
    this.logger.trace(
      {
        agentId,
        provider: event.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId,
        event,
      },
      "agent.manager.notify_waiters.coalesced",
    );
  }

  private async handleStreamEvent(
    agent: ActiveManagedAgent,
    event: AgentStreamEvent,
    options?: HandleStreamEventOptions,
  ): Promise<boolean> {
    event = normalizeProviderStreamEvent(event);
    const identified = attachManagedTurnIdentity(agent, event, options?.fromHistory === true);
    event = identified.event;
    const eventTurnId = identified.turnId;
    const isForegroundEvent = agent.activeForegroundTurnId === eventTurnId;
    this.traceHandleStreamEventStart(agent, event, eventTurnId, isForegroundEvent);
    // A delayed native start cannot reacquire ownership of an already settled turn.
    if (
      eventTurnId &&
      (event.type === "turn_started" || isTurnTerminalEvent(event)) &&
      this.#runs.hasFinalizedTurn(agent, eventTurnId)
    ) {
      return false;
    }

    // Only update timestamp for live events, not history replay
    if (!options?.fromHistory) {
      this.touchUpdatedAt(agent);
      if (this.agentStreamCoalescer.handle(agent.id, event)) {
        this.traceCoalescerBuffered(agent, event, eventTurnId);
        return false;
      }
      this.agentStreamCoalescer.flushFor(agent.id);
    }

    let terminalDisposition: ActiveTurnTerminalDisposition = "untracked";
    if (isTurnTerminalEvent(event)) {
      terminalDisposition = this.applyActiveTurnTerminal(
        agent,
        eventTurnId,
        options?.fromHistory === true,
      );
    }

    const flags: StreamEventFlags = { shouldDispatchEvent: true, shouldNotifyWaiters: true };

    const dispatchPromise = this.dispatchStreamEventByType({
      agent,
      event,
      options,
      isForegroundEvent,
      eventTurnId,
      terminalDisposition,
      flags,
    });
    if (dispatchPromise) {
      await dispatchPromise;
    }

    if (!options?.fromHistory) {
      if (isTurnTerminalEvent(event)) {
        this.#runs.settleTerminalRun(agent.id, eventTurnId);
        if (isForegroundEvent) {
          this.finalizeForegroundTurn(agent, eventTurnId);
        }
      }

      if (flags.shouldDispatchEvent) {
        this.dispatchStream(agent.id, event, { timestamp: new Date().toISOString() });
      }
    }

    this.traceHandleStreamEventEnd(agent, event, eventTurnId, flags);

    return flags.shouldNotifyWaiters;
  }

  private traceHandleStreamEventStart(
    agent: ActiveManagedAgent,
    event: AgentStreamEvent,
    turnId: string | undefined,
    isForegroundEvent: boolean,
  ): void {
    this.logger.trace(
      {
        agentId: agent.id,
        provider: event.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
        isForegroundEvent,
        event,
      },
      "agent.manager.handle_stream_event.start",
    );
  }

  private traceCoalescerBuffered(
    agent: ActiveManagedAgent,
    event: AgentStreamEvent,
    turnId: string | undefined,
  ): void {
    this.logger.trace(
      {
        agentId: agent.id,
        provider: event.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId,
        event,
      },
      "agent.manager.coalescer.buffer",
    );
  }

  private traceHandleStreamEventEnd(
    agent: ActiveManagedAgent,
    event: AgentStreamEvent,
    turnId: string | undefined,
    flags: StreamEventFlags,
  ): void {
    this.logger.trace(
      {
        agentId: agent.id,
        provider: event.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
        shouldDispatchEvent: flags.shouldDispatchEvent,
        shouldNotifyWaiters: flags.shouldNotifyWaiters,
        event,
      },
      "agent.manager.handle_stream_event.end",
    );
  }

  private dispatchStreamEventByType(params: {
    agent: ActiveManagedAgent;
    event: AgentStreamEvent;
    options: HandleStreamEventOptions | undefined;
    isForegroundEvent: boolean;
    eventTurnId: string | undefined;
    terminalDisposition: ActiveTurnTerminalDisposition;
    flags: StreamEventFlags;
  }): Promise<void> | undefined {
    const { agent, event, options, isForegroundEvent, eventTurnId, terminalDisposition, flags } =
      params;
    switch (event.type) {
      case "thread_started":
        this.onStreamThreadStarted(agent);
        return undefined;
      case "usage_updated":
        agent.lastUsage = event.usage;
        this.emitState(agent);
        return undefined;
      case "mode_changed":
        agent.currentModeId = event.currentModeId;
        agent.availableModes = event.availableModes;
        if (agent.runtimeInfo) {
          agent.runtimeInfo = { ...agent.runtimeInfo, modeId: event.currentModeId };
        }
        flags.shouldDispatchEvent = false;
        this.emitState(agent);
        return undefined;
      case "model_changed":
        this.onStreamModelChanged(agent, event.runtimeInfo);
        flags.shouldDispatchEvent = false;
        return undefined;
      case "thinking_option_changed":
        agent.config.thinkingOptionId = event.thinkingOptionId ?? undefined;
        if (agent.runtimeInfo) {
          agent.runtimeInfo = {
            ...agent.runtimeInfo,
            thinkingOptionId: event.thinkingOptionId,
          };
        }
        flags.shouldDispatchEvent = false;
        this.emitState(agent);
        return undefined;
      case "timeline":
        return this.onStreamTimelineEvent({ agent, event, options, flags });
      case "turn_completed":
        this.onStreamTurnCompleted({
          agent,
          event,
          eventTurnId,
          isForegroundEvent,
          terminalDisposition,
        });
        return undefined;
      case "turn_failed":
        return this.onStreamTurnFailed({
          agent,
          event,
          eventTurnId,
          isForegroundEvent,
          terminalDisposition,
          options,
        });
      case "turn_canceled":
        this.onStreamTurnCanceled({
          agent,
          event,
          eventTurnId,
          isForegroundEvent,
          terminalDisposition,
          options,
        });
        return undefined;
      case "turn_started":
        this.onStreamTurnStarted({ agent, eventTurnId, isForegroundEvent, flags });
        return undefined;
      case "permission_requested":
        this.onStreamPermissionRequested(agent, event);
        return undefined;
      case "permission_resolved":
        this.onStreamPermissionResolved({ agent, event, options, flags });
        return undefined;
      default:
        return undefined;
    }
  }

  private onStreamModelChanged(agent: ActiveManagedAgent, runtimeInfo: AgentRuntimeInfo): void {
    agent.runtimeInfo = runtimeInfo;
    // Provider-driven switches must survive restoring the agent, just like
    // a model selected through setAgentModel. A missing runtime model is
    // not authoritative enough to clear an existing selection.
    if (runtimeInfo.model?.trim()) agent.config.model = runtimeInfo.model;
    if (runtimeInfo.thinkingOptionId !== undefined) {
      agent.config.thinkingOptionId = runtimeInfo.thinkingOptionId ?? undefined;
    }
    if (!agent.persistence && runtimeInfo.sessionId) {
      agent.persistence = attachPersistenceCwd(
        { provider: agent.provider, sessionId: runtimeInfo.sessionId },
        agent.cwd,
      );
    }
    agent.currentModeId = runtimeInfo.modeId ?? agent.currentModeId;
    this.emitState(agent);
  }

  private onStreamThreadStarted(agent: ActiveManagedAgent): void {
    const previousSessionId = agent.persistence?.sessionId ?? null;
    const handle = agent.session.describePersistence();
    if (handle) {
      agent.persistence = attachPersistenceCwd(handle, agent.cwd);
      if (agent.persistence?.sessionId !== previousSessionId) {
        this.emitState(agent);
      }
    }
    void this.refreshRuntimeInfo(agent);
  }

  private async onStreamTimelineEvent(params: {
    agent: ActiveManagedAgent;
    event: Extract<AgentStreamEvent, { type: "timeline" }>;
    options: { fromHistory?: boolean } | undefined;
    flags: StreamEventFlags;
  }): Promise<void> {
    const { agent, event, options, flags } = params;

    if (event.item.type === "user_message" && isSystemInjectedEnvelope(event.item.text)) {
      flags.shouldDispatchEvent = false;
      flags.shouldNotifyWaiters = false;
      return;
    }

    if (
      event.item.type === "user_message" &&
      event.item.clientMessageId &&
      this.reconcileSubmittedPromptEcho(agent, event.item, event.turnId)
    ) {
      flags.shouldDispatchEvent = false;
      flags.shouldNotifyWaiters = false;
      return;
    }

    if (options?.fromHistory) {
      this.recordTimeline(
        agent.id,
        event.item,
        event.timestamp ? { timestamp: event.timestamp } : undefined,
      );
      flags.shouldDispatchEvent = false;
      flags.shouldNotifyWaiters = false;
      return;
    }

    this.recordAndDispatchTimelineItem(agent.id, event.item, event.provider, event.turnId);
    if (event.item.type === "user_message") {
      agent.lastUserMessageAt = new Date();
      this.emitState(agent);
    }
    flags.shouldDispatchEvent = false;
    flags.shouldNotifyWaiters = true;
  }

  private recordSettledTurn(
    agent: ActiveManagedAgent,
    turnId: string | undefined,
    outcome: "completed" | "canceled" | "failed",
    terminalDisposition: ActiveTurnTerminalDisposition,
  ): void {
    if (terminalDisposition === "stale" || !turnId) {
      return;
    }
    agent.lastSettledTurn = { turnId, outcome };
  }

  private onStreamTurnCompleted(params: {
    agent: ActiveManagedAgent;
    event: Extract<AgentStreamEvent, { type: "turn_completed" }>;
    eventTurnId: string | undefined;
    isForegroundEvent: boolean;
    terminalDisposition: ActiveTurnTerminalDisposition;
  }): void {
    const { agent, event, eventTurnId, isForegroundEvent, terminalDisposition } = params;
    this.logger.trace(
      {
        agentId: agent.id,
        provider: agent.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId: eventTurnId,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
      },
      "agent.manager.turn.completed",
    );
    if (terminalDisposition === "stale") return;
    this.recordSettledTurn(agent, eventTurnId, "completed", terminalDisposition);
    if (event.usage) {
      agent.lastUsage = { ...agent.lastUsage, ...event.usage };
    }
    // If no usage on turn_completed, keep lastUsage as-is so context window
    // data accumulated during streaming isn't lost when the provider omits
    // it from the completion event.
    agent.lastError = undefined;
    if (
      !isForegroundEvent &&
      !agent.activeForegroundTurnId &&
      agent.lifecycle !== "idle" &&
      !agent.pendingReplacement
    ) {
      (agent as ActiveManagedAgent).lifecycle = "idle";
      this.emitState(agent);
    }
    void this.refreshRuntimeInfo(agent);
  }

  private async onStreamTurnFailed(params: {
    agent: ActiveManagedAgent;
    event: Extract<AgentStreamEvent, { type: "turn_failed" }>;
    eventTurnId: string | undefined;
    isForegroundEvent: boolean;
    terminalDisposition: ActiveTurnTerminalDisposition;
    options: { fromHistory?: boolean } | undefined;
  }): Promise<void> {
    const { agent, event, eventTurnId, isForegroundEvent, terminalDisposition, options } = params;
    this.logger.warn(
      {
        agentId: agent.id,
        provider: agent.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId: eventTurnId,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
        eventTurnId,
        error: event.error,
        code: event.code,
        diagnostic: event.diagnostic,
      },
      "handleStreamEvent: turn_failed",
    );
    if (terminalDisposition === "stale") return;
    this.recordSettledTurn(agent, eventTurnId, "failed", terminalDisposition);
    if (!isForegroundEvent && !agent.activeForegroundTurnId) {
      agent.lifecycle = "error";
    }
    agent.lastError = event.error;
    // Idle failures have no foreground finalizer. Persist provider-side changes
    // such as an unconfirmed tool owner before the failure state is saved.
    const handle = agent.session.describePersistence();
    if (handle) agent.persistence = attachPersistenceCwd(handle, agent.cwd);
    await this.appendSystemErrorTimelineMessage(
      agent,
      event.provider,
      this.formatTurnFailedMessage(event),
      options,
    );
    this.resolvePendingPermissionsForAgent(agent, event.provider, options, "Turn failed");
    if (!isForegroundEvent && !agent.activeForegroundTurnId) {
      this.emitState(agent);
    }
  }

  private onStreamTurnCanceled(params: {
    agent: ActiveManagedAgent;
    event: Extract<AgentStreamEvent, { type: "turn_canceled" }>;
    eventTurnId: string | undefined;
    isForegroundEvent: boolean;
    terminalDisposition: ActiveTurnTerminalDisposition;
    options:
      | {
          fromHistory?: boolean;
        }
      | undefined;
  }): void {
    const { agent, event, eventTurnId, isForegroundEvent, terminalDisposition, options } = params;
    this.logger.trace(
      {
        agentId: agent.id,
        provider: agent.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId: eventTurnId,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
        eventTurnId,
      },
      "agent.manager.turn.canceled",
    );
    if (terminalDisposition === "stale") return;
    this.recordSettledTurn(agent, eventTurnId, "canceled", terminalDisposition);
    if (!isForegroundEvent && !agent.activeForegroundTurnId && !agent.pendingReplacement) {
      agent.lifecycle = "idle";
    }
    agent.lastError = undefined;
    this.resolvePendingPermissionsForAgent(agent, event.provider, options, "Interrupted");
    if (!isForegroundEvent && !agent.activeForegroundTurnId) {
      this.emitState(agent);
    }
  }

  private onStreamTurnStarted(params: {
    agent: ActiveManagedAgent;
    eventTurnId: string | undefined;
    isForegroundEvent: boolean;
    flags: StreamEventFlags;
  }): void {
    const { agent, eventTurnId, isForegroundEvent, flags } = params;
    this.logger.trace(
      {
        agentId: agent.id,
        provider: agent.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId: eventTurnId,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
      },
      "agent.manager.turn.started",
    );
    if (isForegroundEvent) {
      flags.shouldDispatchEvent = false;
      flags.shouldNotifyWaiters = false;
      return;
    }
    if (agent.activeForegroundTurnId) {
      flags.shouldDispatchEvent = false;
      flags.shouldNotifyWaiters = false;
      return;
    }
    this.#runs.trackAutonomousRun(agent.id, eventTurnId ?? null);
    if (eventTurnId) {
      this.openActiveTurn(agent, eventTurnId, new Date());
    }
    agent.lifecycle = "running";
    this.emitState(agent);
  }

  private onStreamPermissionRequested(
    agent: ActiveManagedAgent,
    event: Extract<AgentStreamEvent, { type: "permission_requested" }>,
  ): void {
    const hadPendingPermissions = agent.pendingPermissions.size > 0;
    agent.pendingPermissions.set(event.request.id, event.request);
    if (!hadPendingPermissions && !agent.internal) {
      this.broadcastAgentAttention(agent, "permission");
    }
    this.emitState(agent);
  }

  private onStreamPermissionResolved(params: {
    agent: ActiveManagedAgent;
    event: Extract<AgentStreamEvent, { type: "permission_resolved" }>;
    options: { fromHistory?: boolean } | undefined;
    flags: StreamEventFlags;
  }): void {
    const { agent, event, options, flags } = params;
    agent.pendingPermissions.delete(event.requestId);
    if (!options?.fromHistory && agent.inFlightPermissionResponses.has(event.requestId)) {
      agent.bufferedPermissionResolutions.set(event.requestId, event);
      flags.shouldDispatchEvent = false;
      return;
    }
    this.emitState(agent);
  }

  private resolvePendingPermissionsForAgent(
    agent: ActiveManagedAgent,
    provider: AgentProvider,
    options: { fromHistory?: boolean } | undefined,
    message: string,
  ): void {
    for (const [requestId] of agent.pendingPermissions) {
      agent.pendingPermissions.delete(requestId);
      if (!options?.fromHistory) {
        this.dispatchStream(agent.id, {
          type: "permission_resolved",
          provider,
          requestId,
          resolution: { behavior: "deny", message },
        });
      }
    }
  }

  private recordAndDispatchTimelineItem(
    agentId: string,
    item: AgentTimelineItem,
    provider: AgentProvider,
    turnId?: string,
    options?: { providerMessageId?: string },
  ): AgentStreamEvent {
    const row = this.recordTimeline(agentId, item, { ...options, turnId });
    const event: AgentStreamEvent = {
      type: "timeline",
      item,
      provider,
      ...(turnId !== undefined ? { turnId } : {}),
    };
    this.dispatchStream(agentId, event, {
      seq: row.seq,
      epoch: this.timelineStore.getEpoch(agentId),
      timestamp: row.timestamp,
    });

    if (
      item.type === "tool_call" &&
      item.status === "completed" &&
      item.detail?.type === "shell" &&
      commandMayHaveChangedExternalState(item.detail.command)
    ) {
      const agent = this.#agents.get(agentId);
      if (agent) {
        this.onWorkspaceStateMayHaveChanged?.({ cwd: agent.cwd });
      }
    }

    return event;
  }

  private recordSubmittedPrompt(
    agent: ActiveManagedAgent,
    prompt: AgentPromptInput,
    clientMessageId: string,
    options?: {
      messageId?: string;
      providerMessageId?: string;
      turnId?: string;
      author?: AgentMessageAuthor;
      outputSchema?: unknown;
    },
  ): void {
    if (
      typeof prompt !== "string" &&
      prompt.some((block) => block.type !== "text" || "mimeType" in block)
    )
      agent.recoveryContextComplete = false;
    if (this.timelineStore.getSubmittedUserMessage(agent.id, clientMessageId)) {
      return;
    }
    this.touchUpdatedAt(agent);
    agent.lastUserMessageAt = new Date();
    const item: AgentTimelineItem = {
      type: "user_message",
      text: submittedPromptText(prompt),
      clientMessageId,
      ...(options?.messageId ? { messageId: options.messageId } : {}),
      ...(options?.author ? { author: options.author } : {}),
      ...(options?.outputSchema ? { outputSchema: options.outputSchema } : {}),
    };
    this.recordAndDispatchTimelineItem(agent.id, item, agent.provider, options?.turnId, options);
  }

  private recordFailedStartRequest({ agent, prompt, options }: FailedStartRequest): void {
    const id = options?.clientMessageId ?? randomUUID();
    this.recordSubmittedPrompt(agent, prompt, id, {
      messageId: id,
      author: options?.messageAuthor,
      outputSchema: options?.outputSchema,
    });
  }

  private reconcileSubmittedPromptEcho(
    agent: ActiveManagedAgent,
    item: Extract<AgentTimelineItem, { type: "user_message" }>,
    turnId?: string,
  ): AgentTimelineRow | null {
    const { clientMessageId, messageId } = item;
    if (!clientMessageId) return null;
    let existing = this.timelineStore.getSubmittedUserMessage(agent.id, clientMessageId);
    if (!existing) {
      this.recordSubmittedPrompt(agent, item.text, clientMessageId, {
        messageId: clientMessageId,
        ...(messageId ? { providerMessageId: messageId } : {}),
        ...(turnId ? { turnId } : {}),
      });
      existing = this.timelineStore.getSubmittedUserMessage(agent.id, clientMessageId);
    }
    if (!existing || existing.item.type !== "user_message") return null;
    if (messageId) {
      const enriched = this.timelineStore.enrichSubmittedUserMessage(
        agent.id,
        clientMessageId,
        messageId,
      );
      if (enriched) this.enqueueDurableTimelineUpdate(agent.id, enriched);
    }
    return existing;
  }

  private async appendSystemErrorTimelineMessage(
    agent: ActiveManagedAgent,
    provider: AgentProvider,
    message: string,
    options?: { fromHistory?: boolean },
  ): Promise<void> {
    if (options?.fromHistory) {
      return;
    }

    const normalized = message.trim();
    if (!normalized) {
      return;
    }

    const text = `${SYSTEM_ERROR_PREFIX} ${normalized}`;
    const lastItem = await this.getLastItemFromStores(agent.id);
    if (lastItem?.type === "assistant_message" && lastItem.text === text) {
      return;
    }

    const item: AgentTimelineItem = { type: "assistant_message", text };
    const row = this.recordTimeline(agent.id, item);
    this.dispatchStream(
      agent.id,
      {
        type: "timeline",
        item,
        provider,
      },
      {
        seq: row.seq,
        epoch: this.timelineStore.getEpoch(agent.id),
        timestamp: row.timestamp,
      },
    );
  }

  private formatTurnFailedMessage(
    event: Extract<AgentStreamEvent, { type: "turn_failed" }>,
  ): string {
    const base = event.error.trim();
    const parts = [base.length > 0 ? base : "Provider run failed"];
    const code = event.code?.trim();
    if (code) {
      parts.push(`code: ${code}`);
    }
    const diagnostic = event.diagnostic?.trim();
    if (diagnostic && diagnostic !== base) {
      parts.push(diagnostic);
    }
    return parts.join("\n\n");
  }

  private recordTimeline(
    agentId: string,
    item: AgentTimelineItem,
    options?: {
      timestamp?: string;
      providerMessageId?: string;
      turnId?: string;
      persist?: boolean;
    },
  ): AgentTimelineRow {
    item = limitAgentTimelineItemContent(item);
    const row = this.timelineStore.append(agentId, item, options);
    if (options?.persist !== false) {
      this.enqueueDurableTimelineAppend(agentId, row);
    }
    return row;
  }

  private emitState(agent: ManagedAgent, options?: { persist?: boolean }): void {
    // Keep attention as an edge-triggered unread signal, not a level signal.
    this.checkAndSetAttention(agent);
    if (options?.persist !== false) {
      this.enqueueBackgroundPersist(agent);
    }

    this.syncFeaturesFromSession(agent);

    this.logger.trace(
      {
        agentId: agent.id,
        provider: agent.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId: agent.activeForegroundTurnId ?? undefined,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
        pendingPermissions: agent.pendingPermissions.size,
        persist: options?.persist !== false,
      },
      "agent.manager.emit_state",
    );

    this.dispatch({
      type: "agent_state",
      agent: { ...agent },
    });
  }

  private syncFeaturesFromSession(agent: ManagedAgent): void {
    if ("session" in agent && agent.session?.features) {
      agent.features = agent.session.features;
    }
  }

  private checkAndSetAttention(agent: ManagedAgent): void {
    const previousStatus = this.previousStatuses.get(agent.id);
    const currentStatus = agent.lifecycle;

    // Track the new status
    this.previousStatuses.set(agent.id, currentStatus);

    // Skip attention tracking for internal agents
    if (agent.internal) {
      return;
    }

    // Skip if already requires attention
    if (agent.attention.requiresAttention) {
      return;
    }

    // Check if agent transitioned from running to idle (finished)
    if (previousStatus === "running" && currentStatus === "idle") {
      agent.attention = {
        requiresAttention: true,
        attentionReason: "finished",
        attentionTimestamp: new Date(),
      };
      this.broadcastAgentAttention(agent, "finished");
      return;
    }

    // Check if agent entered error state
    if (previousStatus !== "error" && currentStatus === "error") {
      agent.attention = {
        requiresAttention: true,
        attentionReason: "error",
        attentionTimestamp: new Date(),
      };
      this.broadcastAgentAttention(agent, "error");
      return;
    }
  }

  private enqueueBackgroundPersist(agent: ManagedAgent): void {
    const task = this.persistSnapshot(agent).catch((err) => {
      this.logger.error({ err, agentId: agent.id }, "Failed to persist agent snapshot");
    });
    this.trackBackgroundTask(task);
  }

  private enqueueDurableTimelineAppend(agentId: string, row: AgentTimelineRow): void {
    if (!this.durableTimelineBuffer) {
      return;
    }
    this.durableTimelineBuffer.enqueue(agentId, row);
  }

  private enqueueDurableTimelineBulkInsert(
    agentId: string,
    rows: readonly AgentTimelineRow[],
  ): void {
    if (!this.durableTimelineStore || rows.length === 0) {
      return;
    }
    for (const row of rows) this.durableTimelineBuffer?.enqueue(agentId, row);
  }

  private enqueueDurableTimelineUpdate(agentId: string, row: AgentTimelineRow): void {
    if (!this.durableTimelineStore) return;
    const task = (async () => {
      await this.durableTimelineBuffer?.flush(agentId);
      await this.durableTimelineStore?.updateCommittedRow(agentId, row);
    })().catch((err) => {
      this.logger.error(
        { err, agentId, seq: row.seq, itemType: row.item.type },
        "Failed to enrich durable timeline row",
      );
    });
    this.trackBackgroundTask(task);
  }

  private trackBackgroundTask(task: Promise<void>): void {
    this.backgroundTasks.add(task);
    void task.finally(() => {
      this.backgroundTasks.delete(task);
    });
  }

  private trackAgentRegistrationOperation<T>(result: Promise<T>): Promise<T> {
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    this.agentRegistrationTasks.add(settled);
    void settled.then(() => {
      this.agentRegistrationTasks.delete(settled);
      return undefined;
    });
    return result;
  }

  /**
   * Flush any background persistence work (best-effort).
   */
  async flush(): Promise<void> {
    await this.flushTasks({ includeAgentRegistrations: false });
  }

  /**
   * Flush persistence and agent registrations that crossed the synchronous
   * shutdown barrier. Those registrations own provider sessions until they
   * either install them or close them.
   */
  async flushForShutdown(): Promise<void> {
    await this.flushTasks({ includeAgentRegistrations: true });
  }

  private async flushTasks(options: { includeAgentRegistrations: boolean }): Promise<void> {
    this.agentStreamCoalescer.flushAll();
    await this.durableTimelineBuffer?.flushAll();
    // Drain tasks, including tasks spawned while awaiting.
    while (
      this.backgroundTasks.size > 0 ||
      (options.includeAgentRegistrations && this.agentRegistrationTasks.size > 0)
    ) {
      const pending = options.includeAgentRegistrations
        ? [...this.backgroundTasks, ...this.agentRegistrationTasks]
        : [...this.backgroundTasks];
      await Promise.allSettled(pending);
    }
  }

  private broadcastAgentAttention(
    agent: ManagedAgent,
    reason: "finished" | "error" | "permission",
  ): void {
    if (isDelegatedAgent(agent)) {
      return;
    }

    this.onAgentAttention?.({
      agentId: agent.id,
      provider: agent.provider,
      reason,
    });
  }

  private dispatchStream(
    agentId: string,
    event: AgentStreamEvent,
    metadata?: {
      seq?: number;
      epoch?: string;
      timestamp?: string;
    },
  ): void {
    if (event.type === "timeline") {
      event = {
        ...event,
        item: limitAgentTimelineItemContent(event.item),
      };
    }
    const agent = this.#agents.get(agentId);
    this.logger.trace(
      {
        agentId,
        provider: event.provider,
        sessionId: agent?.persistence?.sessionId ?? undefined,
        turnId: getAgentStreamEventTurnId(event),
        metadata,
        event,
      },
      "agent.manager.dispatch_stream",
    );
    this.dispatch({ type: "agent_stream", agentId, event, ...metadata });
  }

  private dispatch(event: AgentManagerEvent): void {
    for (const subscriber of this.subscribers) {
      if (
        subscriber.agentId &&
        event.type === "agent_stream" &&
        subscriber.agentId !== event.agentId
      ) {
        continue;
      }
      if (
        subscriber.agentId &&
        event.type === "agent_state" &&
        subscriber.agentId !== event.agent.id
      ) {
        continue;
      }
      if (
        subscriber.agentId &&
        event.type === "provider_subagent" &&
        subscriber.agentId !==
          (event.event.type === "upsert"
            ? event.event.subagent.parentAgentId
            : event.event.parentAgentId)
      ) {
        continue;
      }
      // Skip internal agents for global subscribers (those without a specific agentId)
      if (!subscriber.agentId && this.eventBelongsToInternalAgent(event)) {
        continue;
      }
      subscriber.callback(event);
    }
  }

  private eventBelongsToInternalAgent(event: AgentManagerEvent): boolean {
    if (event.type === "agent_state") return event.agent.internal === true;
    if (event.type === "agent_stream") return this.#agents.get(event.agentId)?.internal === true;
    if (event.type !== "provider_subagent") return false;
    const parentAgentId =
      event.event.type === "upsert"
        ? event.event.subagent.parentAgentId
        : event.event.parentAgentId;
    return this.#agents.get(parentAgentId)?.internal === true;
  }

  private async normalizeConfig(
    config: AgentSessionConfig,
    options: NormalizeConfigOptions = {},
  ): Promise<AgentSessionConfig> {
    const normalized: AgentSessionConfig = { ...config };

    // Always resolve cwd to absolute path for consistent history file lookup
    if (normalized.cwd) {
      normalized.cwd = resolve(normalized.cwd);
      try {
        const cwdStats = await stat(normalized.cwd);
        if (!cwdStats.isDirectory()) {
          throw new Error(`Working directory is not a directory: ${normalized.cwd}`);
        }
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          (error as NodeJS.ErrnoException).code === "ENOENT"
        ) {
          throw new Error(`Working directory does not exist: ${normalized.cwd}`, { cause: error });
        }
        if (error instanceof Error) {
          throw error;
        }
        throw new Error(`Failed to access working directory: ${normalized.cwd}`, { cause: error });
      }
    }

    if (typeof normalized.model === "string") {
      const trimmed = normalized.model.trim();
      normalized.model = trimmed.length > 0 && trimmed !== "default" ? trimmed : undefined;
    }

    const shouldResolveDefaultModel = options.resolveDefaultModel ?? true;
    if (shouldResolveDefaultModel && !normalized.model) {
      const defaultModelId = await this.resolveDefaultModelId(normalized);
      if (defaultModelId) {
        normalized.model = defaultModelId;
      }
    }

    return this.applyProviderConfiguration(normalized);
  }

  private applyProviderConfiguration(config: AgentSessionConfig): AgentSessionConfig {
    const definition = this.providerDefinitions.get(config.provider);
    if (config.providerOptions !== undefined && !definition?.validateOptions) {
      throw new Error(`Provider '${config.provider}' does not accept providerOptions`);
    }
    const validatedOptions = definition?.validateOptions?.(config.providerOptions);
    const withOptions = definition?.applyOptions
      ? definition.applyOptions(config, validatedOptions)
      : config;
    this.validateToolPolicyServers(withOptions);
    if (withOptions.toolPolicy && !definition?.applyToolPolicy) {
      throw new Error(
        `Provider '${config.provider}' cannot preapprove exact MCP tools for unattended execution`,
      );
    }
    return definition?.applyToolPolicy
      ? definition.applyToolPolicy(withOptions, withOptions.toolPolicy)
      : withOptions;
  }

  private validateToolPolicyServers(config: AgentSessionConfig): void {
    if (!config.toolPolicy) return;
    const serverNames = new Set(Object.keys(config.mcpServers ?? {}));
    for (const grant of config.toolPolicy.preapproved) {
      if (!serverNames.has(grant.server)) {
        throw new Error(
          `toolPolicy preapproval '${grant.server}.${grant.tool}' requires MCP server '${grant.server}' in the same agent request`,
        );
      }
    }
  }

  private async resolveDefaultModelId(config: AgentSessionConfig): Promise<string | undefined> {
    const client = this.clients.get(config.provider);
    if (!client) {
      return undefined;
    }
    try {
      const catalog = await client.fetchCatalog({
        scope: "workspace",
        cwd: config.cwd,
        force: false,
      });
      return (catalog.models.find((model) => model.isDefault) ?? catalog.models[0])?.id;
    } catch {
      // Provider may not support model listing — leave model undefined.
      return undefined;
    }
  }

  private async prepareSessionConfig(
    config: AgentSessionConfig,
    agentId: string,
    env?: Record<string, string>,
  ): Promise<PreparedSessionConfig> {
    const storedConfig = await this.normalizeConfig(stripInternalopenKalsMcpServer(config), {
      env,
    });
    const noInternalTools = storedConfig.openkalsTools === "none";
    const managedPiContext =
      storedConfig.provider === "pi" &&
      (storedConfig.providerOptions?.factoryManagedGoalContext === true ||
        storedConfig.providerOptions?.factorySessionGoal !== undefined ||
        storedConfig.nativeIntegrationPolicy === "explicit-only");
    const launchConfig = this.applyDaemonAppendSystemPrompt(
      withRuntimeopenKalsMcpServer({
        config: storedConfig,
        agentId,
        // Factory-managed Pi goals intentionally cannot load MCP. The
        // daemon's optional internal server is not a user-required server.
        // Keep explicit external servers in storedConfig so Pi still fails
        // closed when those capabilities were requested.
        mcpBaseUrl: noInternalTools || managedPiContext ? null : this.mcpBaseUrl,
        mcpAuthToken: this.mcpAuthToken,
      }),
    );
    return { storedConfig, launchConfig };
  }

  private applyDaemonAppendSystemPrompt(config: AgentSessionConfig): AgentSessionConfig {
    const daemonAppendSystemPrompt = this.appendSystemPrompt.trim();
    const next = { ...config };
    delete next.daemonAppendSystemPrompt;

    return daemonAppendSystemPrompt
      ? {
          ...next,
          daemonAppendSystemPrompt,
        }
      : next;
  }

  async #buildLaunchContext(
    agentId: string,
    client: AgentClient,
    cwd: string,
    env?: Record<string, string>,
    openkalsTools: "all" | "none" = "all",
    factoryManagedGoal = false,
  ): Promise<AgentLaunchContext> {
    const context: AgentLaunchContext = {
      agentId,
      canSelectModelAfterCapacity: () => {
        const agent = this.#agents.get(agentId);
        if (!agent) return false;
        return (
          !agent.labels["openkals.factory.id"]?.trim() &&
          !agent.labels["openkals.coworker.run-id"]?.trim()
        );
      },
      env: {
        ...env,
        OPENKALS_AGENT_ID: agentId,
        OPENKALS_AGENT_CWD: cwd,
      },
    };
    if (factoryManagedGoal) {
      const factorySessionToken = Object.freeze({});
      this.#factorySessionTokens.set(agentId, factorySessionToken);
      context.factorySessionToken = factorySessionToken;
    }
    if (
      openkalsTools !== "none" &&
      this.openkalsToolsEnabled &&
      client.capabilities.supportsNativeopenKalsTools &&
      this.openkalsToolCatalogFactory
    ) {
      context.openkalsTools = await this.openkalsToolCatalogFactory({ callerAgentId: agentId });
    }
    return context;
  }

  private resolveProviderLaunchConfig(
    launchConfig: AgentSessionConfig,
    launchContext: AgentLaunchContext,
  ): AgentSessionConfig {
    return launchContext.openkalsTools
      ? stripInternalopenKalsMcpServer(launchConfig)
      : launchConfig;
  }

  private async requireAvailableClient(options: { provider: AgentProvider }): Promise<AgentClient> {
    const client = this.clients.get(options.provider);
    if (!client) {
      const configuredProviders = this.getConfiguredProviderIds();
      throw new Error(
        `Unknown provider '${options.provider}'. Configured providers: ${formatProviderList(
          configuredProviders,
        )}.`,
      );
    }

    let unavailableReason: string | null = null;
    try {
      const available = await client.isAvailable();
      if (available) {
        return client;
      }
    } catch (error) {
      unavailableReason = error instanceof Error ? error.message : String(error);
    }

    const availableProviders = (await this.listProviderAvailability())
      .filter((entry) => entry.available)
      .map((entry) => entry.provider);
    const providerList = formatProviderList(availableProviders);
    const reason = unavailableReason ? ` Reason: ${unavailableReason}.` : "";
    throw new Error(
      `Provider '${options.provider}' is not available.${reason} Available providers: ${providerList}. Use one of those providers, or install/configure '${options.provider}'.`,
    );
  }

  private requireEnabledProvider(provider: AgentProvider): void {
    if (this.providerEnabled.get(provider) === false) {
      throw new Error(`Provider '${provider}' is disabled`);
    }
  }

  private getConfiguredProviderIds(): AgentProvider[] {
    return Array.from(new Set([...this.providerEnabled.keys(), ...this.clients.keys()]));
  }

  private requireClient(provider: AgentProvider): AgentClient {
    const client = this.clients.get(provider);
    if (!client) {
      throw new Error(`No client registered for provider '${provider}'`);
    }
    return client;
  }

  async archiveNativeSessionBestEffort(
    provider: AgentProvider,
    persistence: AgentPersistenceHandle | null | undefined,
  ): Promise<void> {
    if (!persistence) return;
    const client = this.clients.get(provider);
    if (!client?.archiveNativeSession) return;
    try {
      await client.archiveNativeSession(persistence);
    } catch (error) {
      this.logger.warn(
        { error, provider, sessionId: persistence.sessionId },
        "Failed to archive native session (best-effort)",
      );
    }
  }

  private async unarchiveNativeSession(
    provider: AgentProvider,
    persistence: AgentPersistenceHandle | null | undefined,
  ): Promise<void> {
    if (!persistence) return;
    const client = this.clients.get(provider);
    if (!client?.unarchiveNativeSession) return;
    await client.unarchiveNativeSession(persistence);
  }

  #requireAgent(id: string): LiveManagedAgent {
    const normalizedId = validateAgentId(id, "requireAgent");
    const agent = this.#agents.get(normalizedId);
    if (!agent) {
      throw new Error(`Unknown agent '${normalizedId}'`);
    }
    return agent;
  }

  #requireSessionAgent(id: string): ActiveManagedAgent {
    const agent = this.#requireAgent(id);
    if (agent.session === null) {
      throw new Error(`Agent '${agent.id}' has no managed session`);
    }
    return agent;
  }

  #requirePublicAgent(id: string): LiveManagedAgent {
    const agent = this.#requireAgent(id);
    if (agent.internal) {
      throw new Error(`Unknown agent '${agent.id}'`);
    }
    return agent;
  }
}

export function commandMayHaveChangedExternalState(command: string): boolean {
  const normalized = command.toLowerCase();
  // Commands that operate on remote state and do NOT trigger local file
  // watchers. Local git mutations (commit, checkout, merge, rebase, reset,
  // pull) are already caught by watchers on .git/HEAD and refs/heads/.
  return (
    // GitHub PR operations (merge, close, create, edit, comment, review)
    /\bgh\s+pr\s+(merge|close|create|edit|comment|review)\b/.test(normalized) ||
    // Pushes to remote — local refs unchanged, but remote state (PR checks,
    // mergeable status) may shift immediately after.
    /\bgit\s+push\b/.test(normalized) ||
    // Fetches update refs/remotes/ which our watchers do not watch, so
    // ahead/behind counts can drift stale until the next refresh.
    /\bgit\s+fetch\b/.test(normalized)
  );
}
