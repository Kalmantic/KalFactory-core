import type { ComponentType } from "react";
import type { openKalsApi } from "@openkals/client";
import type { ZodType, input as ZodInput, output as ZodOutput } from "zod";
import type { PluginRpcContract } from "./rpc.js";

export interface PluginTheme {
  readonly colors: {
    readonly surface0: string;
    readonly surface1: string;
    readonly border: string;
    readonly foreground: string;
    readonly foregroundMuted: string;
    readonly accent: string;
    readonly accentForeground: string;
    readonly statusDanger: string;
    readonly statusSuccess: string;
    /** Amber semantic status. Absent on older hosts. */
    readonly statusWarning?: string;
    /** Accessible semantic status colors for the fixed dark Factory terminal. */
    readonly statusOnDarkSuccess?: string;
    readonly statusOnDarkWarning?: string;
    readonly statusOnDarkDanger?: string;
    /** Quiet-factory panel. Absent on hosts older than the quiet-factory theme. */
    readonly surface2?: string;
    /** Caption text. Absent on older hosts. */
    readonly foregroundCaption?: string;
    /** Send-back reason text. Absent on older hosts; fall back to statusDanger. */
    readonly sendbackText?: string;
    /** The one Tangerine fill. Absent on older hosts; fall back to accent only for a primary action. */
    readonly sendbackFill?: string;
  };
  /** Semantic typography. Absent on older hosts; keep platform-readable defaults. */
  readonly typography?: {
    readonly uiFamily: string;
    readonly dataFamily: string;
    readonly displayFamily: string;
    readonly baseSize: number;
  };
}

export interface PluginOpenAgentOptions {
  pin?: boolean;
}

export interface PluginProjectSelection {
  readonly projectId: string;
  readonly rootPath: string;
  readonly displayName: string;
  readonly projectKind: "git" | "non_git" | "directory";
  /** True when this host has a pinned workspace in the project; absent on older/unknown hosts. */
  readonly hasPinnedWorkspace?: boolean;
}

export interface PluginPickProjectOptions {
  method: "folder" | "github" | "new";
  suggestedName?: string;
}

export interface PluginAgentConversationDocument {
  readonly fileName: string;
  readonly sourcePath: string;
}

export interface PluginAgentConversationBeforeSubmitInput {
  readonly text: string;
  readonly documents: readonly PluginAgentConversationDocument[];
}

export interface PluginAgentConversationProps {
  readonly agentId: string;
  readonly beforeSubmit?: (input: PluginAgentConversationBeforeSubmitInput) => Promise<void>;
  /** Host-local input state. It is not a server-side agent status. */
  readonly onInputStateChange?: (input: {
    readonly queuedMessageCount: number;
    readonly isSending: boolean;
  }) => void;
  /** Reports the settled result of a normal host composer submission attempt. */
  readonly onSubmitResult?: (result: "queued" | "submitted" | "failed") => void;
}

export interface PluginAgentPermissionsProps {
  readonly agentId: string;
  readonly workspaceId: string;
  /** Match the observed attempt before exposing its pending permission actions. */
  readonly expectedLabels?: Readonly<Record<string, string>>;
}

export interface PluginDocument {
  readonly fileName: string;
  readonly mimeType: string;
  readonly base64: string;
}

export interface PluginHost {
  readonly id: string;
  readonly label: string;
  /** Whether this host can keep a Factory intake conversation embedded in its workspace panel. */
  readonly supportsAgentConversation?: boolean;
  /** Coworker workspace ownership, document transport and embedded conversation are available. */
  readonly supportsCoworkerRuns?: boolean;
  readonly IconButton?: ComponentType<{
    icon: string;
    label: string;
    onPress(): void;
    disabled?: boolean;
    expanded?: boolean;
    selected?: boolean;
    testID?: string;
  }>;
  readonly DocumentPreview?: ComponentType<{ document: PluginDocument }>;
  downloadDocument?(document: PluginDocument): Promise<void>;
  copyWorkspaceFileLink?(path: string): Promise<void>;
  /** Link to a plugin resource through this host/workspace; no host filesystem URL. */
  copyWorkspacePanelLink?(panelId: string, panelContext: PluginPanelContext): Promise<void>;
  openPairPicker?(agentId: string): void;
  /**
   * Host-owned composer submits inside plugin panels are neutral, so the plugin may own the
   * panel's single primary accent action. Absent on older hosts.
   */
  readonly supportsPluginPanelPrimaryAction?: boolean;
  /** Workspace-panel hosts may provide an embedded conversation surface for an existing agent. */
  readonly AgentConversation?: ComponentType<PluginAgentConversationProps>;
  /** Host-owned permission cards for an existing agent; absent on older apps. */
  readonly AgentPermissions?: ComponentType<PluginAgentPermissionsProps>;
  /** Host-owned formatted instruction editor; Markdown remains the saved representation. */
  readonly InstructionEditor?: ComponentType<{
    value: string;
    onChange(value: string): void;
    readOnly: boolean;
    theme: PluginTheme;
  }>;
  /** Original bytes selected on this device, before upload to the selected host. */
  pickDocuments?(): Promise<readonly { originalName: string; base64: string }[] | null>;
  /** Surface-local guard for route changes and host switching. Cleanup unregisters it. */
  setBeforeLeave?(guard: (() => Promise<boolean>) | null): () => void;
  /** Read-only, workspace-scoped repository analysis supplied by hosts with Profiler installed. */
  readonly repoInsights?: PluginRepoInsights;
  /** Update this workspace panel's JSON resource identity/presentation without opening another tab. */
  setPanelContext?(panelContext: PluginPanelContext): void;
  openWorkspace(workspaceId: string, panelId?: string, panelContext?: PluginPanelContext): void;
  openAgent(agentId: string, options?: PluginOpenAgentOptions): void;
  /** Host-owned acquisition on this host. Cancel returns null without navigating away. */
  pickProject?(options: PluginPickProjectOptions): Promise<PluginProjectSelection | null>;
  /** Registered projects, including those with no workspace yet. */
  listProjects?(): Promise<readonly PluginProjectSelection[]>;
  /**
   * The provider the user explicitly saved as the default for this host and
   * launch context. Null when they did not. Callers still apply workflow
   * requirements and live readiness.
   */
  readLaunchProviderDefault?(
    context: "factory_planning" | "factory_station",
  ): Promise<string | null>;
  /**
   * Opens provider setup on this host. Null opens the provider list so the
   * user can choose another provider. Review state stays in the Factory panel.
   */
  openProviderSetup?(providerId: string | null): void;
  reportUsage(event: { name: string; properties?: Readonly<Record<string, string>> }): void;
}

export interface PluginRepoInsightsAnalysis {
  readonly version: 1;
  readonly totalFindings: number;
  readonly totalReadinessChecks: number;
  readonly warningCount: number;
  readonly warnings: readonly {
    readonly source: "claude" | "codex" | "cursor" | null;
    readonly kind: "unavailable" | "truncated" | "unreadable" | "analysis";
    readonly count: number;
  }[];
  /** Recorded sessions only; an absent source has unknown coverage, not zero sessions. */
  readonly sourceSessions: readonly {
    readonly source: "claude" | "codex" | "cursor";
    readonly sessions: number;
  }[];
}

export interface PluginRepoInsightsFindingCost {
  readonly occurrences: number;
  readonly sessions: number;
  /** Estimated wasted duration; never a measurement of time saved. */
  readonly wastedMs: number;
}

export interface PluginRepoInsightsResult {
  readonly state: "pending" | "ready" | "error";
  readonly generatedAt: number | null;
  readonly coverage: {
    readonly sessions: number;
    readonly scannedRepo: boolean;
    readonly windowDays: number;
    readonly maxSessionsPerSource: number;
    readonly sources: readonly string[];
    readonly caveat: string;
  } | null;
  readonly readiness: {
    readonly score: number;
    readonly checks: readonly {
      readonly label: string;
      readonly pass: boolean;
      readonly note: string;
    }[];
  } | null;
  readonly findings: readonly {
    readonly ruleId: string;
    readonly lens: string;
    readonly severity: string;
    readonly title: string;
    readonly recommendation: string;
    readonly costLabel: string;
    readonly detail?: string;
    readonly impact?: string;
    readonly disclaimer?: string | null;
    readonly cost?: PluginRepoInsightsFindingCost;
    readonly lastSeen?: number | null;
  }[];
  /** Bounded, path-free analysis detail. Raw evidence and diagnostic text remain on the host. */
  readonly analysis?: PluginRepoInsightsAnalysis;
  readonly error: string | null;
}

export interface PluginRepoInsights {
  /** Starts once per selected workspace directory; refresh is an explicit user action. */
  start(options?: { refresh?: boolean }): Promise<PluginRepoInsightsResult>;
  status(): Promise<PluginRepoInsightsResult>;
}

export interface PluginHostProps {
  theme: PluginTheme;
  host: PluginHost;
  layout: {
    compact: boolean;
    platform: "ios" | "android" | "web";
  };
}

export interface PluginSurfaceProps extends PluginHostProps {}

export interface PluginWorkspaceSnapshot {
  readonly id: string;
  readonly projectId: string;
  readonly projectDisplayName: string;
  readonly projectRootPath: string;
  readonly directory: string;
  readonly projectKind: "git" | "non_git" | "directory";
  readonly kind: "directory" | "local_checkout" | "checkout" | "worktree";
  readonly name: string;
  readonly title: string | null;
  readonly status: "needs_input" | "failed" | "running" | "attention" | "done";
  readonly statusEnteredAt: string | null;
  readonly archivingAt: string | null;
  readonly diffStat: { readonly additions: number; readonly deletions: number } | null;
}

export interface PluginAgentSnapshot {
  readonly id: string;
  readonly workspaceId: string;
  readonly provider: string;
  readonly status: "initializing" | "idle" | "running" | "error" | "closed";
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastActivityAt: string;
  readonly title: string | null;
  readonly cwd: string;
  readonly model: string | null;
  readonly currentModeId: string | null;
  readonly thinkingOptionId: string | null;
  readonly requiresAttention: boolean;
  readonly attentionReason: "finished" | "error" | "permission" | null;
  readonly parentAgentId: string | null;
  readonly labels: Readonly<Record<string, string>>;
}

interface PluginWorkspacePanelBase {
  id: string;
  title: string;
  icon: string;
}

export interface PluginWorkspacePanelProps extends PluginHostProps {
  /** False while a retained workspace panel is hidden. Keep drafts mounted; pause observation. */
  readonly active?: boolean;
  context: "workspace";
  workspaceId: string;
  /** Optional JSON resource identity from the selected workspace tab. */
  panelContext?: PluginPanelContext;
}

export type PluginPanelContext =
  | null
  | boolean
  | number
  | string
  | PluginPanelContext[]
  | { [key: string]: PluginPanelContext };

export interface PluginAgentPanelProps extends PluginHostProps {
  context: "agent";
  workspaceId: string;
  agentId: string;
}

export type PluginWorkspacePanelContribution =
  | (PluginWorkspacePanelBase & {
      context: "workspace";
      Component: ComponentType<PluginWorkspacePanelProps>;
    })
  | (PluginWorkspacePanelBase & {
      context: "agent";
      Component: ComponentType<PluginAgentPanelProps>;
    });

export interface PluginSurfaceContribution {
  id: string;
  title?: string;
  Component: ComponentType<PluginSurfaceProps>;
}

export interface PluginSidebarContribution {
  id: string;
  title: string;
  icon: string;
  surface: string;
}

export interface PluginAttachmentSourceContribution {
  id: string;
  title: string;
  icon: string;
  pickerTitle: string;
  searchPlaceholder: string;
  search: PluginRpcContract;
}

export interface PluginCommandCapabilities {
  openkals: openKalsApi;
  rpc<InputSchema extends ZodType, OutputSchema extends ZodType>(
    contract: PluginRpcContract<InputSchema, OutputSchema>,
    input: ZodInput<InputSchema>,
  ): Promise<ZodOutput<OutputSchema>>;
  openSurface(id: string): void;
  openWorkspace(workspaceId: string, panelId?: string): void;
}

export interface PluginGlobalCommandContext extends PluginCommandCapabilities {
  context: "global";
}

export interface PluginWorkspaceCommandContext extends PluginCommandCapabilities {
  context: "workspace";
  workspace: PluginWorkspaceSnapshot;
  openPanel(id: string): void;
}

export interface PluginAgentCommandContext extends PluginCommandCapabilities {
  context: "agent";
  workspace: PluginWorkspaceSnapshot;
  agent: PluginAgentSnapshot;
  openPanel(id: string): void;
}

interface PluginCommandCenterItemBase {
  id: string;
  title: string;
  icon: string;
  keywords?: readonly string[];
}

export type PluginCommandCenterItemContribution =
  | (PluginCommandCenterItemBase & {
      context: "global";
      onSelect(context: PluginGlobalCommandContext): void | Promise<void>;
    })
  | (PluginCommandCenterItemBase & {
      context: "workspace";
      onSelect(context: PluginWorkspaceCommandContext): void | Promise<void>;
    })
  | (PluginCommandCenterItemBase & {
      context: "agent";
      onSelect(context: PluginAgentCommandContext): void | Promise<void>;
    });

/** A location hint from the packaged daemon, not authenticated runtime authority. */
export interface PluginPackagedRuntimeLocation {
  readonly resourcesPath: string;
  readonly nodeExecPath: string;
}

/** Captured from the connected daemon and configured plugin identity. */
export interface PluginTrustedHostContext {
  readonly serverId: string;
  /** Connected daemon state directory (OPENKALS_HOME), not the OS account home. */
  readonly home: string;
  readonly pluginId: string;
  /** Configured plugin ID, scoped by serverId; not a generated installation UUID. */
  readonly installationId: string;
  readonly packagedRuntime: Readonly<PluginPackagedRuntimeLocation> | null;
}

export interface PluginCallerIdentity {
  readonly uid: string;
  readonly email: string | null;
  readonly emailVerified: boolean;
}

/** Daemon-captured authority at RPC admission; never taken from RPC input. */
export interface PluginRpcCaller {
  readonly sessionId: string;
  readonly clientId: string;
  readonly identity: Readonly<PluginCallerIdentity> | null;
  readonly isOwner: boolean;
  readonly canSteer: boolean;
}

export interface PluginHandlerContext {
  openkals: openKalsApi;
  readonly host?: Readonly<PluginTrustedHostContext>;
  /**
   * Null for daemon-internal calls. Gate once on features.pluginRpcCaller.
   * COMPAT(pluginRpcCaller): absent before v2.6.24; remove optionality after 2027-05-18.
   */
  readonly caller?: Readonly<PluginRpcCaller> | null;
}

export interface PluginContext {
  handle<InputSchema extends ZodType, OutputSchema extends ZodType>(
    contract: PluginRpcContract<InputSchema, OutputSchema>,
    handler: (
      input: ZodOutput<InputSchema>,
      context: PluginHandlerContext,
    ) => ZodInput<OutputSchema> | Promise<ZodInput<OutputSchema>>,
  ): void;
  addSurface(
    id: string,
    Component: ComponentType<PluginSurfaceProps>,
    options?: { title?: string },
  ): void;
  addSidebarItem(contribution: PluginSidebarContribution): void;
  addWorkspacePanel(contribution: PluginWorkspacePanelContribution): void;
  addCommandCenterItem(contribution: PluginCommandCenterItemContribution): void;
  addAttachmentSource(contribution: PluginAttachmentSourceContribution): void;
}

export type PluginCleanup = () => void | Promise<void>;

export type PluginContribution = (plugin: PluginContext) => PluginCleanup;
