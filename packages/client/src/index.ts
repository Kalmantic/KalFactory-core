import type {
  AgentSnapshotPayload,
  CreateAgentRequestMessage,
  FetchWorkspacesRequestMessage,
  FetchWorkspacesResponseMessage,
  FactorySessionGoalState,
  FactorySessionGoalTransition,
  FactoryGoalTurnStart,
  FactoryGoalTurnStop,
  FactoryGoalTurnWait,
  FactoryGoalTurnWaitResult,
  GetProvidersSnapshotResponseMessage,
  ListAvailableProvidersResponse,
  ListProviderFeaturesRequestMessage,
  ListProviderFeaturesResponseMessage,
  ListProviderModelsResponseMessage,
  ListProviderModesResponseMessage,
  MutableDaemonConfig,
  MutableDaemonConfigPatch,
  ProviderDiagnosticResponseMessage,
  ProviderUsageListResponseMessage,
  ProjectPlacementPayload,
  RefreshProvidersSnapshotResponseMessage,
  SendAgentMessageRequest,
  SessionOutboundMessage,
  WorkspaceDescriptorPayload,
  WorkspaceCreateRequest,
} from "@openkals/protocol/messages";
import { DaemonClient } from "./daemon-client.js";
import type { SteeringPolicy, SteeringSnapshot } from "@openkals/protocol/multiplayer/steering";
import type {
  PeopleListSnapshot,
  VerifiedPersonIdentity,
} from "@openkals/protocol/multiplayer/rpc-schemas";
import type {
  FetchAgentHistoryOptions,
  FetchAgentsEntry,
  FetchAgentsOptions,
  FetchAgentsPageInfo,
  FetchAgentTimelineCursor,
  FetchAgentTimelineDirection,
  FetchAgentTimelinePayload,
  FetchAgentTimelineProjection,
  WaitForFinishResult,
} from "./daemon-client.js";

/**
 * Coding turns routinely run for minutes, so the handle waits far longer than
 * the transport's own conservative default.
 */
const DEFAULT_WAIT_FOR_FINISH_MS = 10 * 60_000;

export type ConnectionState =
  | { status: "idle" }
  | { status: "connecting"; attempt: number }
  | { status: "connected" }
  | { status: "disconnected"; reason?: string }
  | { status: "disposed" };

export interface openKalsLogger {
  debug(obj: object, msg?: string): void;
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
  error(obj: object, msg?: string): void;
}

export interface openKalsClientConfig {
  url: string;
  clientId?: string;
  appVersion?: string;
  runtimeGeneration?: number | null;
  password?: string;
  authHeader?: string;
  suppressSendErrors?: boolean;
  logger?: openKalsLogger;
  connectTimeoutMs?: number;
  e2ee?: {
    enabled?: boolean;
    daemonPublicKeyB64?: string;
  };
  reconnect?: {
    enabled?: boolean;
    baseDelayMs?: number;
    maxDelayMs?: number;
  };
  runtimeMetricsIntervalMs?: number;
  runtimeMetricsWindowMs?: number;
}

export type openKalsWorkspace = WorkspaceDescriptorPayload;
export type openKalsAgent = AgentSnapshotPayload;
export type openKalsAgentListOptions = FetchAgentsOptions;
export type openKalsAgentHistoryOptions = FetchAgentHistoryOptions;
export type openKalsAgentHistoryResult = Extract<
  SessionOutboundMessage,
  { type: "fetch_agent_history_response" }
>["payload"];

export interface openKalsAgentListResult {
  requestId: string;
  subscriptionId?: string | null;
  entries: FetchAgentsEntry[];
  pageInfo: FetchAgentsPageInfo;
}
export type openKalsWorkspaceListOptions = Omit<
  FetchWorkspacesRequestMessage,
  "type" | "requestId"
> & {
  requestId?: string;
};

export interface openKalsWorkspaceListResult {
  requestId: string;
  subscriptionId?: string | null;
  entries: openKalsWorkspace[];
  pageInfo: FetchWorkspacesResponseMessage["payload"]["pageInfo"];
}

export interface openKalsWorkspaceOpenOptions {
  cwd: string;
  requestId?: string;
}

export type openKalsWorkspaceCreateOptions = Omit<WorkspaceCreateRequest, "type" | "requestId"> & {
  requestId?: string;
};

export interface openKalsWorkspaceArchiveResult {
  requestId: string;
  workspaceId: string;
  archivedAt: string | null;
  error: string | null;
}

export type openKalsWorkspaceUpdate = Extract<
  SessionOutboundMessage,
  { type: "workspace_update" }
>["payload"];

export type openKalsWorkspaceUpdateHandler = (update: openKalsWorkspaceUpdate) => void;

export interface openKalsWorkspaceHandle {
  readonly id: string;
  readonly projectId: string | null;
  readonly directory: string | null;
  readonly name: string | null;
  readonly status: openKalsWorkspace["status"] | null;
  readonly agents: {
    create(options: openKalsWorkspaceAgentCreateOptions): Promise<openKalsAgentHandle>;
  };
  current(): openKalsWorkspace | null;
  refresh(options?: { requestId?: string }): Promise<openKalsWorkspace | null>;
  setTitle(title: string | null, requestId?: string): Promise<{ title: string | null }>;
  archive(requestId?: string): Promise<openKalsWorkspaceArchiveResult>;
  /**
   * Subscribes to already-emitted daemon workspace_update events for this id.
   * This returns a local unsubscribe function; it does not own app cache state or
   * send a daemon unsubscribe RPC. Call `workspaces.list({ subscribe: {} })` when
   * the daemon should start streaming workspace directory updates.
   */
  subscribe(handler: (update: openKalsWorkspaceUpdate) => void): () => void;
}

export interface openKalsWorkspaceActions {
  list(options?: openKalsWorkspaceListOptions): Promise<openKalsWorkspaceListResult>;
  ref(workspace: string | openKalsWorkspace): openKalsWorkspaceHandle;
  open(
    input: string | openKalsWorkspaceOpenOptions,
    requestId?: string,
  ): Promise<openKalsWorkspaceHandle>;
  create(options: openKalsWorkspaceCreateOptions): Promise<openKalsWorkspaceHandle>;
  archive(
    workspace: string | openKalsWorkspaceHandle,
    requestId?: string,
  ): Promise<openKalsWorkspaceArchiveResult>;
  /**
   * Local event subscription over the low-level driver's workspace_update stream.
   * The returned function only removes this SDK listener.
   */
  subscribe(handler: openKalsWorkspaceUpdateHandler): () => void;
}

type openKalsAgentSessionConfig = CreateAgentRequestMessage["config"];
export type openKalsAgentProvider = openKalsAgentSessionConfig["provider"];

export type openKalsProviderFeatureValues = Record<string, unknown>;

export interface openKalsAgentConfig {
  /** Provider and model in `provider/model` format. */
  provider: string;
  modeId?: openKalsAgentSessionConfig["modeId"];
  thinkingOptionId?: openKalsAgentSessionConfig["thinkingOptionId"];
  featureValues?: openKalsProviderFeatureValues;
  /** JSON-safe provider-native settings, validated by the selected provider. */
  options?: openKalsAgentSessionConfig["providerOptions"];
  systemPrompt?: openKalsAgentSessionConfig["systemPrompt"];
  toolPolicy?: openKalsAgentSessionConfig["toolPolicy"];
  mcpServers?: openKalsAgentSessionConfig["mcpServers"];
}

export interface openKalsAgentCreateOptions {
  config: openKalsAgentConfig;
  cwd: string;
  /** Bind to an existing workspace while retaining a descendant working directory. */
  workspaceId?: string;
  parent?: string | openKalsAgentHandle;
  title?: openKalsAgentSessionConfig["title"];
  env?: CreateAgentRequestMessage["env"];
  prompt?: string;
  clientMessageId?: string;
  outputSchema?: Record<string, unknown>;
  images?: CreateAgentRequestMessage["images"];
  attachments?: CreateAgentRequestMessage["attachments"];
  git?: CreateAgentRequestMessage["git"];
  worktree?: CreateAgentRequestMessage["worktree"];
  autoArchive?: CreateAgentRequestMessage["autoArchive"];
  requestId?: string;
  labels?: Record<string, string>;
  // COMPAT(createAgentOpenkalsTools): added in v0.5.0-beta.3, remove optional after 2027-02-22.
  openkalsTools?: "all" | "none";
}

export type openKalsWorkspaceAgentCreateOptions = Omit<
  openKalsAgentCreateOptions,
  "cwd" | "workspaceId"
>;

export interface openKalsAgentRefetchResult {
  agent: openKalsAgent;
  project: ProjectPlacementPayload | null;
}

export interface openKalsAgentTimelineRefetchOptions {
  direction?: FetchAgentTimelineDirection;
  cursor?: FetchAgentTimelineCursor;
  limit?: number;
  projection?: FetchAgentTimelineProjection;
  requestId?: string;
}

export interface openKalsAgentSendOptions {
  messageId?: string;
  images?: Array<{ data: string; mimeType: string }>;
  attachments?: SendAgentMessageRequest["attachments"];
  activeTurnBehavior?: "interrupt" | "steer";
  outputSchema?: Record<string, unknown>;
}

export interface openKalsAgentRunOptions extends openKalsAgentSendOptions {
  timeoutMs?: number;
}

export type openKalsAgentRunResult = WaitForFinishResult;

export type openKalsAgentUpdate = Extract<
  SessionOutboundMessage,
  { type: "agent_update" }
>["payload"];

export type openKalsAgentStream = Extract<
  SessionOutboundMessage,
  { type: "agent_stream" }
>["payload"];

export type openKalsAgentUpdateHandler = (update: openKalsAgentUpdate) => void;

export interface openKalsAgentTimelineHandle {
  /**
   * Fetches a fresh timeline page through the existing daemon RPC. If the daemon
   * includes an agent snapshot in the response, the parent handle is updated to
   * that value.
   */
  refetch(options?: openKalsAgentTimelineRefetchOptions): Promise<FetchAgentTimelinePayload>;
  /**
   * Local listener for agent_stream events matching this handle id. It does not
   * retain timeline entries or own application cache state.
   */
  subscribe(handler: (event: openKalsAgentStream) => void): () => void;
}

export interface openKalsAgentHandle {
  readonly id: string;
  readonly workspaceId: string | null;
  readonly cwd: string | null;
  readonly status: openKalsAgent["status"] | null;
  readonly timeline: openKalsAgentTimelineHandle;
  current(): openKalsAgent | null;
  refresh(requestId?: string): Promise<openKalsAgentRefetchResult | null>;
  send(text: string, options?: openKalsAgentSendOptions): Promise<void>;
  /** Sends a prompt and resolves when that turn finishes or needs attention. */
  run(text: string, options?: openKalsAgentRunOptions): Promise<openKalsAgentRunResult>;
  /** Waits for the current turn, including one started with `prompt`. */
  waitForFinish(timeoutMs?: number): Promise<openKalsAgentRunResult>;
  cancel(): Promise<void>;
  archive(): Promise<{ archivedAt: string }>;
  retire(input: {
    expectedMessageId: string;
    expectedProvider: string;
    expectedModel: string;
  }): ReturnType<DaemonClient["retireAgentRuntime"]>;
  recoverQuota(input: { expectedMessageId: string }): ReturnType<DaemonClient["recoverOwnerQuota"]>;
  inspectRecoveryHandoff(input: {
    requestId: string;
  }): ReturnType<DaemonClient["inspectRecoveryHandoff"]>;
  inspectRetainedRecoveryTurn(input: {
    requestId: string;
  }): ReturnType<DaemonClient["inspectRetainedRecoveryTurn"]>;
  reconcileRecoveryResult(input: {
    requestId: string;
  }): ReturnType<DaemonClient["reconcileRecoveryResult"]>;
  inspectRecoveryGoalSettlement(input: {
    requestId: string;
  }): ReturnType<DaemonClient["inspectRecoveryGoalSettlement"]>;
  completeRecoveryGoal(input: {
    requestId: string;
    fence: string;
  }): ReturnType<DaemonClient["completeRecoveryGoal"]>;
  inspectRecoveryTurnResult(input: {
    requestId: string;
  }): ReturnType<DaemonClient["inspectRecoveryTurnResult"]>;
  detach(): Promise<void>;
  /** Factory-owned goals are available only on compatible hosts. */
  getFactorySessionGoal(): Promise<FactorySessionGoalState>;
  transitionFactorySessionGoal(
    input: FactorySessionGoalTransition,
  ): Promise<FactorySessionGoalState>;
  startFactoryGoalTurn(input: FactoryGoalTurnStart): Promise<{ turnId: string }>;
  stopFactoryGoalTurn(
    input: FactoryGoalTurnStop,
  ): Promise<{ status: "settled" | "refused" | "not_running" }>;
  waitFactoryGoalTurn(input: FactoryGoalTurnWait): Promise<FactoryGoalTurnWaitResult>;
  subscribe(handler: (update: openKalsAgentUpdate) => void): () => void;
}

export interface openKalsAgentActions {
  /** True only when the connected host advertises all managed Pi lifecycle capabilities. */
  supportsFactoryPiGoals?(): Promise<boolean>;
  supportsFactoryNativeCodexGoals?(): boolean;
  supportsFactoryCodexDeferredGoals?(): boolean;
  assertPromptOutputSchemaSupport?(): void;
  list(options?: openKalsAgentListOptions): Promise<openKalsAgentListResult>;
  /** Includes persisted agents whose provider is no longer available. */
  listHistory?(options?: openKalsAgentHistoryOptions): Promise<openKalsAgentHistoryResult>;
  ref(agent: string | openKalsAgent): openKalsAgentHandle;
  create(options: openKalsAgentCreateOptions): Promise<openKalsAgentHandle>;
  /**
   * Local event subscription over the low-level driver's agent_update stream.
   * The returned function only removes this SDK listener.
   */
  subscribe(handler: openKalsAgentUpdateHandler): () => void;
}

export type openKalsProviderModelsResult = ListProviderModelsResponseMessage["payload"];
export type openKalsProviderModesResult = ListProviderModesResponseMessage["payload"];
type openKalsProviderFeaturesDraft = ListProviderFeaturesRequestMessage["draftConfig"];
export interface openKalsProviderFeaturesInput extends Omit<
  openKalsProviderFeaturesDraft,
  "provider" | "model"
> {
  /** Provider and model in `provider/model` format. */
  provider: string;
}
export type openKalsProviderFeaturesResult = ListProviderFeaturesResponseMessage["payload"];
export type openKalsProviderAvailabilityResult = ListAvailableProvidersResponse["payload"];
export type openKalsProviderSnapshotResult = GetProvidersSnapshotResponseMessage["payload"];
export type openKalsProviderSnapshotUpdate = Extract<
  SessionOutboundMessage,
  { type: "providers_snapshot_update" }
>["payload"];
export type openKalsProviderRefreshResult = RefreshProvidersSnapshotResponseMessage["payload"];
export type openKalsProviderDiagnosticResult = ProviderDiagnosticResponseMessage["payload"];
export type openKalsProviderUsageListResult = ProviderUsageListResponseMessage["payload"];

export interface openKalsProviderListOptions {
  cwd?: string;
  requestId?: string;
}

export interface openKalsProviderRefreshOptions {
  cwd?: string;
  providers?: openKalsAgentProvider[];
  requestId?: string;
}

export interface openKalsProviderWaitOptions extends openKalsProviderListOptions {
  timeoutMs?: number;
}

export interface openKalsProviderActions {
  listModels(
    provider: openKalsAgentProvider,
    options?: openKalsProviderListOptions,
  ): Promise<openKalsProviderModelsResult>;
  listModes(
    provider: openKalsAgentProvider,
    options?: openKalsProviderListOptions,
  ): Promise<openKalsProviderModesResult>;
  listFeatures(
    draftConfig: openKalsProviderFeaturesInput,
    options?: { requestId?: string },
  ): Promise<openKalsProviderFeaturesResult>;
  listAvailable(options?: { requestId?: string }): Promise<openKalsProviderAvailabilityResult>;
  snapshot(options?: openKalsProviderListOptions): Promise<openKalsProviderSnapshotResult>;
  /** Resolves after the daemon's lazy provider discovery has finished. */
  waitForReady(options?: openKalsProviderWaitOptions): Promise<openKalsProviderSnapshotResult>;
  refresh(options?: openKalsProviderRefreshOptions): Promise<openKalsProviderRefreshResult>;
  diagnostic(
    provider: openKalsAgentProvider,
    options?: { requestId?: string },
  ): Promise<openKalsProviderDiagnosticResult>;
  listUsage(options?: { requestId?: string }): Promise<openKalsProviderUsageListResult>;
  subscribe(handler: (update: openKalsProviderSnapshotUpdate) => void): () => void;
}

export interface openKalsConfigActions {
  /**
   * Reads daemon config through the existing config RPC. Provider profiles,
   * custom provider entries, keys/env, custom binaries, and provider enablement
   * are currently config-file-shaped daemon state, so the SDK exposes this raw
   * typed surface instead of pretending there are higher-level provider-settings
   * RPCs.
   */
  get(requestId?: string): Promise<{ requestId: string; config: MutableDaemonConfig }>;
  /**
   * Patches daemon config through the existing config RPC. The daemon validates
   * and persists supported fields; unsupported provider/settings workflows remain
   * daemon gaps until first-class RPCs exist.
   */
  patch(
    config: MutableDaemonConfigPatch,
    requestId?: string,
  ): Promise<{ requestId: string; config: MutableDaemonConfig }>;
}

export interface openKalsMultiplayerActions {
  supportsSteering(): boolean;
  presentIdentity(idToken: string): Promise<VerifiedPersonIdentity>;
  clearIdentity(): Promise<void>;
  getSteering(): Promise<SteeringSnapshot>;
  setSteering(input: { expectedRevision: string; policy: SteeringPolicy }): Promise<string>;
  decideSteering(input: { sessionId: string; decision: "allow" | "block" }): Promise<string>;
  listPeople(): Promise<PeopleListSnapshot>;
}

export interface openKalsApi {
  /** COMPAT(multiplayerApi): added in v2.6.24; remove optionality after 2027-05-18 once SDK floor >= 2.6.24. */
  readonly multiplayer?: openKalsMultiplayerActions;
  readonly workspaces: openKalsWorkspaceActions;
  readonly agents: openKalsAgentActions;
  readonly providers: openKalsProviderActions;
  readonly config: openKalsConfigActions;
}

export interface openKalsClient extends openKalsApi {
  connect(): Promise<void>;
  close(): Promise<void>;
  ensureConnected(): void;
  getConnectionState(): ConnectionState;
}

export function createopenKalsClient(config: openKalsClientConfig): openKalsClient {
  const daemonClient = new DaemonClient({
    ...config,
    clientId: config.clientId ?? createGeneratedClientId(),
    clientType: "cli",
  });
  return {
    ...createopenKalsApi(daemonClient),
    connect: () => daemonClient.connect(),
    close: () => daemonClient.close(),
    ensureConnected: () => daemonClient.ensureConnected(),
    getConnectionState: () => daemonClient.getConnectionState(),
  };
}

export function createopenKalsApi(daemonClient: DaemonClient): openKalsApi {
  const createAgentHandle = createAgentHandleFactory(daemonClient);
  const createAgent = async (
    options: openKalsAgentCreateOptions,
    placement?: { workspaceId: string; cwd: string },
  ) => {
    const { config: agentConfig, cwd, parent, title, prompt, ...requestOptions } = options;
    const { provider: providerModel, options: providerOptions, ...runtimeConfig } = agentConfig;
    const { provider, model } = parseProviderModel(providerModel);
    // COMPAT(factorySessionGoalsV1): added in v1.3.7; remove after 2027-05-03.
    if (
      provider === "pi" &&
      providerOptions?.factorySessionGoal !== undefined &&
      daemonClient.getLastServerInfoMessage()?.features?.factorySessionGoalsV1 !== true
    ) {
      throw new Error(
        "Factory-managed Pi goals require an updated host with session-goal support.",
      );
    }
    if (
      providerOptions?.factorySessionAttempt !== undefined &&
      daemonClient.getLastServerInfoMessage()?.features?.factoryPiReservationsV1 !== true
    ) {
      throw new Error(
        "Factory-managed Pi attempts require a host with durable reservation support.",
      );
    }
    const effectiveCwd = placement?.cwd ?? cwd;
    const agent = await daemonClient.createAgent({
      ...requestOptions,
      config: {
        ...runtimeConfig,
        provider,
        model,
        cwd: effectiveCwd,
        ...(title !== undefined ? { title } : {}),
        ...(providerOptions !== undefined ? { providerOptions } : {}),
      },
      ...(placement ? { workspaceId: placement.workspaceId } : {}),
      ...(parent ? { callerAgentId: resolveAgentId(parent) } : {}),
      ...(prompt !== undefined ? { initialPrompt: prompt } : {}),
    });
    return createAgentHandle(agent);
  };
  const createWorkspaceHandle = createWorkspaceHandleFactory(daemonClient, createAgent);

  return {
    workspaces: {
      list: (options) => daemonClient.fetchWorkspaces(options),
      ref: (workspace) => createWorkspaceHandle(workspace),
      open: (input, requestId) =>
        openWorkspace(daemonClient, createWorkspaceHandle, input, requestId),
      create: async ({ requestId, ...options }) => {
        const result = await daemonClient.createWorkspace(options, requestId);
        if (result.error || !result.workspace) {
          throw new Error(result.error ?? "The daemon did not create a workspace");
        }
        return createWorkspaceHandle(result.workspace);
      },
      archive: (workspace, requestId) =>
        daemonClient.archiveWorkspace(resolveWorkspaceId(workspace), requestId),
      subscribe: (handler) =>
        daemonClient.on("workspace_update", (message) => {
          handler(message.payload);
        }),
    },
    agents: {
      assertPromptOutputSchemaSupport: () => daemonClient.assertPromptOutputSchemaSupport(),
      supportsFactoryCodexDeferredGoals: () =>
        daemonClient.getLastServerInfoMessage()?.features?.factoryCodexDeferredGoalsV1 === true,
      supportsFactoryNativeCodexGoals: () =>
        daemonClient.getLastServerInfoMessage()?.features?.factoryNativeCodexGoalsV1 === true,
      supportsFactoryPiGoals: async () => {
        const features = daemonClient.getLastServerInfoMessage()?.features;
        const hostReady =
          features?.factorySessionGoalsV1 === true &&
          features.factoryPiReservationsV1 === true &&
          features.factoryGoalSchedulingV1 === true &&
          features.factoryGoalTurnReceiptsV1 === true;
        if (!hostReady) return false;
        return daemonClient.supportsFactoryPiGoals().catch(() => false);
      },
      list: (options) => daemonClient.fetchAgents(options),
      listHistory: (options) => daemonClient.fetchAgentHistory(options),
      ref: (agent) => createAgentHandle(agent),
      create: (options) => createAgent(options),
      subscribe: (handler) =>
        daemonClient.on("agent_update", (message) => {
          handler(message.payload);
        }),
    },
    providers: {
      listModels: (provider, options) => daemonClient.listProviderModels(provider, options),
      listModes: (provider, options) => daemonClient.listProviderModes(provider, options),
      listFeatures: ({ provider: providerModel, ...draftConfig }, options) => {
        const { provider, model } = parseProviderModel(providerModel);
        return daemonClient.listProviderFeatures({ ...draftConfig, provider, model }, options);
      },
      listAvailable: (options) => daemonClient.listAvailableProviders(options),
      snapshot: (options) => daemonClient.getProvidersSnapshot(options),
      waitForReady: (options) => waitForProvidersReady(daemonClient, options),
      refresh: (options) => daemonClient.refreshProvidersSnapshot(options),
      diagnostic: (provider, options) => daemonClient.getProviderDiagnostic(provider, options),
      listUsage: (options) => daemonClient.listProviderUsage(options),
      subscribe: (handler) =>
        daemonClient.on("providers_snapshot_update", (message) => {
          handler(message.payload);
        }),
    },
    config: {
      get: (requestId) => daemonClient.getDaemonConfig(requestId),
      patch: (patch, requestId) => daemonClient.patchDaemonConfig(patch, requestId),
    },
    multiplayer: {
      supportsSteering: () =>
        daemonClient.getLastServerInfoMessage()?.features?.multiplayerSteering === true,
      presentIdentity: (token) => daemonClient.presentIdentity(token),
      clearIdentity: () => daemonClient.clearIdentity(),
      getSteering: () => daemonClient.getSteering(),
      setSteering: (input) => daemonClient.setSteering(input),
      decideSteering: (input) => daemonClient.decideSteering(input),
      listPeople: () => daemonClient.listPeople(),
    },
  };
}

type WorkspaceHandleFactory = (workspace: string | openKalsWorkspace) => openKalsWorkspaceHandle;
type AgentHandleFactory = (agent: string | openKalsAgent) => openKalsAgentHandle;
type CreateAgent = (
  options: openKalsAgentCreateOptions,
  placement?: { workspaceId: string; cwd: string },
) => Promise<openKalsAgentHandle>;

function createWorkspaceHandleFactory(
  daemonClient: DaemonClient,
  createAgent: CreateAgent,
): WorkspaceHandleFactory {
  return (workspace) => {
    const id = typeof workspace === "string" ? workspace : workspace.id;
    let current = typeof workspace === "string" ? null : workspace;

    const refresh = async (options?: { requestId?: string }) => {
      let cursor: string | undefined;
      let requestId = options?.requestId;
      do {
        const result = await daemonClient.fetchWorkspaces({
          requestId,
          page: { limit: 200, ...(cursor ? { cursor } : {}) },
        });
        const match = result.entries.find((entry) => entry.id === id);
        if (match) {
          current = match;
          return current;
        }
        cursor = result.pageInfo.nextCursor ?? undefined;
        requestId = undefined;
      } while (cursor);
      current = null;
      return current;
    };

    return {
      id,
      get projectId() {
        return current?.projectId ?? null;
      },
      get directory() {
        return current?.workspaceDirectory ?? null;
      },
      get name() {
        return current?.name ?? null;
      },
      get status() {
        return current?.status ?? null;
      },
      agents: {
        create: async (options) => {
          const snapshot = current ?? (await refresh());
          if (!snapshot?.workspaceDirectory) {
            throw new Error(`Workspace ${id} has no available directory`);
          }
          return createAgent(
            { ...options, cwd: snapshot.workspaceDirectory },
            { workspaceId: id, cwd: snapshot.workspaceDirectory },
          );
        },
      },
      current: () => current,
      refresh,
      setTitle: (title, requestId) => daemonClient.setWorkspaceTitle(id, title, requestId),
      archive: async (requestId) => {
        const result = await daemonClient.archiveWorkspace(id, requestId);
        if (current) {
          current = { ...current, archivingAt: result.archivedAt };
        }
        return result;
      },
      subscribe: (handler) =>
        daemonClient.on("workspace_update", (message) => {
          const update = message.payload;
          if (update.kind === "upsert" && update.workspace.id === id) {
            current = update.workspace;
            handler(update);
          }
          if (update.kind === "remove" && update.id === id) {
            current = null;
            handler(update);
          }
        }),
    };
  };
}

function createAgentHandleFactory(daemonClient: DaemonClient): AgentHandleFactory {
  return (agent) => {
    const id = typeof agent === "string" ? agent : agent.id;
    let current = typeof agent === "string" ? null : agent;

    const handle: openKalsAgentHandle = {
      id,
      timeline: {
        refetch: async (options) => {
          const result = await daemonClient.fetchAgentTimeline(id, options);
          if (result.agent) {
            current = result.agent;
          }
          return result;
        },
        subscribe: (handler) =>
          daemonClient.on("agent_stream", (message) => {
            if (message.payload.agentId === id) {
              handler(message.payload);
            }
          }),
      },
      get workspaceId() {
        return current?.workspaceId ?? null;
      },
      get cwd() {
        return current?.cwd ?? null;
      },
      get status() {
        return current?.status ?? null;
      },
      current: () => current,
      refresh: async (requestId) => {
        const result = await daemonClient.fetchAgent({ agentId: id, requestId });
        current = result?.agent ?? null;
        return result;
      },
      send: async (text, options) => {
        await daemonClient.sendAgentMessage(id, text, options);
      },
      run: async (text, options) => {
        const { timeoutMs, ...sendOptions } = options ?? {};
        await daemonClient.sendAgentMessage(id, text, sendOptions);
        const result = await daemonClient.waitForFinish(
          id,
          timeoutMs ?? DEFAULT_WAIT_FOR_FINISH_MS,
        );
        if (result.final) {
          current = result.final;
        }
        return result;
      },
      waitForFinish: async (timeoutMs) => {
        const result = await daemonClient.waitForFinish(
          id,
          timeoutMs ?? DEFAULT_WAIT_FOR_FINISH_MS,
        );
        if (result.final) {
          current = result.final;
        }
        return result;
      },
      cancel: async () => {
        await daemonClient.cancelAgent(id);
      },
      archive: async () => {
        const result = await daemonClient.archiveAgent(id);
        if (current) {
          current = { ...current, archivedAt: result.archivedAt };
        }
        return result;
      },
      retire: async (input) => {
        const result = await daemonClient.retireAgentRuntime({ agentId: id, ...input });
        if (current && result.kind === "retired")
          current = { ...current, archivedAt: result.archivedAt };
        return result;
      },
      recoverQuota: (input) => daemonClient.recoverOwnerQuota({ agentId: id, ...input }),
      inspectRetainedRecoveryTurn: (input) =>
        daemonClient.inspectRetainedRecoveryTurn({
          agentId: id,
          handoffRequestId: input.requestId,
        }),
      reconcileRecoveryResult: (input) =>
        daemonClient.reconcileRecoveryResult({
          agentId: id,
          handoffRequestId: input.requestId,
        }),
      inspectRecoveryGoalSettlement: (input) =>
        daemonClient.inspectRecoveryGoalSettlement({
          agentId: id,
          handoffRequestId: input.requestId,
        }),
      completeRecoveryGoal: (input) =>
        daemonClient.completeRecoveryGoal({
          agentId: id,
          handoffRequestId: input.requestId,
          fence: input.fence,
        }),
      inspectRecoveryTurnResult: (input) =>
        daemonClient.inspectRecoveryTurnResult({ agentId: id, handoffRequestId: input.requestId }),
      inspectRecoveryHandoff: (input) =>
        daemonClient.inspectRecoveryHandoff({ agentId: id, handoffRequestId: input.requestId }),
      detach: async () => {
        await daemonClient.detachAgent(id);
      },
      getFactorySessionGoal: async () => {
        requireFactorySessionGoals(daemonClient);
        return daemonClient.getFactorySessionGoal(id);
      },
      transitionFactorySessionGoal: async (input) => {
        requireFactorySessionGoals(daemonClient);
        return daemonClient.transitionFactorySessionGoal(id, input);
      },
      startFactoryGoalTurn: async (input) => {
        requireFactoryGoalScheduling(daemonClient);
        return daemonClient.startFactoryGoalTurn(id, input);
      },
      stopFactoryGoalTurn: async (input) => {
        requireFactoryGoalScheduling(daemonClient);
        return daemonClient.stopFactoryGoalTurn(id, input);
      },
      waitFactoryGoalTurn: async (input) => {
        const features = daemonClient.getLastServerInfoMessage()?.features;
        if (features?.factoryGoalTurnReceiptsV1 !== true)
          throw new Error("Factory turn receipts are not supported by this host.");
        // COMPAT(factoryDispatchResults): added in v2.6.18, remove after 2027-05-17.
        const needsDispatchLookup =
          input.expectedTurnId === undefined || input.expectedPromptDigest !== undefined;
        if (needsDispatchLookup && features.factoryGoalDispatchResultsV1 !== true)
          throw new Error(
            "Update the host to recover a Factory dispatch without its turn acknowledgement.",
          );
        return daemonClient.waitFactoryGoalTurn(id, input);
      },
      subscribe: (handler) =>
        daemonClient.on("agent_update", (message) => {
          const update = message.payload;
          if (update.kind === "upsert" && update.agent.id === id) {
            current = update.agent;
            handler(update);
          }
          if (update.kind === "remove" && update.agentId === id) {
            current = null;
            handler(update);
          }
        }),
    };

    return handle;
  };
}

function requireFactorySessionGoals(daemonClient: DaemonClient): void {
  // COMPAT(factorySessionGoalsV1): added in v1.3.7; remove after 2027-05-03.
  if (daemonClient.getLastServerInfoMessage()?.features?.factorySessionGoalsV1 !== true) {
    throw new Error("Factory-managed Pi goals require an updated host with session-goal support.");
  }
}

function requireFactoryGoalScheduling(daemonClient: DaemonClient): void {
  if (daemonClient.getLastServerInfoMessage()?.features?.factoryGoalSchedulingV1 !== true)
    throw new Error("Factory-managed goal scheduling is not supported by this host.");
}

async function openWorkspace(
  daemonClient: DaemonClient,
  createWorkspaceHandle: WorkspaceHandleFactory,
  input: string | openKalsWorkspaceOpenOptions,
  requestId?: string,
): Promise<openKalsWorkspaceHandle> {
  const options = typeof input === "string" ? { cwd: input, requestId } : input;
  const result = await daemonClient.openProject(options.cwd, options.requestId);
  if (result.error || !result.workspace) {
    throw new Error(result.error ?? `The daemon did not open a workspace for ${options.cwd}`);
  }
  return createWorkspaceHandle(result.workspace);
}

function resolveWorkspaceId(workspace: string | openKalsWorkspaceHandle): string {
  return typeof workspace === "string" ? workspace : workspace.id;
}

function resolveAgentId(agent: string | openKalsAgentHandle): string {
  return typeof agent === "string" ? agent : agent.id;
}

function parseProviderModel(selection: string): { provider: string; model: string } {
  const separator = selection.indexOf("/");
  if (separator <= 0 || separator === selection.length - 1) {
    throw new Error('Expected config.provider in "provider/model" format');
  }
  return {
    provider: selection.slice(0, separator),
    model: selection.slice(separator + 1),
  };
}

function waitForProvidersReady(
  daemonClient: DaemonClient,
  options: openKalsProviderWaitOptions = {},
): Promise<openKalsProviderSnapshotResult> {
  // COMPAT(providersSnapshotCwd): added in v0.3.2, remove gate after 2027-02-10.
  if (daemonClient.getLastServerInfoMessage()?.features?.providersSnapshotCwd !== true) {
    return Promise.reject(new Error("Update the host to wait for provider discovery."));
  }

  const { timeoutMs = 60_000, ...snapshotOptions } = options;

  return new Promise((resolve, reject) => {
    let settled = false;
    let requestId: string | null = null;
    let snapshotCwd: string | undefined;
    const pendingUpdates = new Map<string | undefined, openKalsProviderSnapshotUpdate>();
    let latestEntries: openKalsProviderSnapshotResult["entries"] = [];

    const cleanup = () => {
      clearTimeout(timeout);
      unsubscribe();
    };
    const finish = (snapshot: openKalsProviderSnapshotResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(snapshot);
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error instanceof Error ? error : new Error(String(error)));
    };
    const updateMatches = (update: openKalsProviderSnapshotUpdate) => update.cwd === snapshotCwd;

    const unsubscribe = daemonClient.on("providers_snapshot_update", (message) => {
      const update = message.payload;
      if (!requestId) {
        pendingUpdates.set(update.cwd, update);
        return;
      }
      if (!updateMatches(update)) return;
      latestEntries = update.entries;
      if (update.entries.some((entry) => entry.status === "loading")) return;
      finish({ ...update, requestId });
    });

    const timeout = setTimeout(() => {
      const loading = latestEntries
        .filter((entry) => entry.status === "loading")
        .map((entry) => entry.provider)
        .join(", ");
      fail(
        new Error(
          loading
            ? `Timed out waiting for providers: ${loading}`
            : "Timed out waiting for provider discovery",
        ),
      );
    }, timeoutMs);

    void daemonClient
      .getProvidersSnapshot(snapshotOptions)
      .then((snapshot) => {
        requestId = snapshot.requestId;
        snapshotCwd = snapshot.cwd;
        latestEntries = snapshot.entries;
        if (!snapshot.entries.some((entry) => entry.status === "loading")) {
          finish(snapshot);
          return;
        }
        const pendingUpdate = pendingUpdates.get(snapshotCwd);
        if (pendingUpdate && !pendingUpdate.entries.some((entry) => entry.status === "loading")) {
          finish({ ...pendingUpdate, requestId });
        }
        return undefined;
      })
      .catch(fail);
  });
}

function createGeneratedClientId(): string {
  const randomId =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : Math.random().toString(36).slice(2);
  return `openkals-sdk-${randomId}`;
}
