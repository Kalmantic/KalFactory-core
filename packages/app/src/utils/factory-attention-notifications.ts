import { type FactorySidebarHostSummary, type FactorySidebarRow } from "./factory-sidebar-summary";

export interface FactoryAttentionNotification {
  title: string;
  body: string;
  data: {
    serverId: string;
    workspaceId: string;
    factoryId: string;
    factoryPanelId?: "factory-floor" | "factory-pr";
  };
}

interface SeenFactory {
  revision: number;
  attentionFingerprint: string | null;
}

const decisionCauseCopy: Record<string, string> = {
  accept_plan: "A plan is waiting for your approval.",
  accept_gap: "A gap decision is waiting for you.",
  paid_dependency: "A paid dependency needs your approval.",
  confirm_recovery: "Recovery needs your decision.",
  station_failed: "A station failed and needs a recovery decision.",
  review_exhausted: "Review retries are exhausted and need your decision.",
  waiting_for_provider: "The model provider is unavailable. Choose a recovery action.",
};

/** One tracker per host connection; the first complete scan arms it without replaying old work. */
export interface FactoryAttentionNotificationState {
  connectionEpoch: number;
  armed: boolean;
  seen: Map<string, SeenFactory>;
}

function factoryKey(row: FactorySidebarRow): string {
  // Factory IDs are repository-scoped, and paths alone may exist on several hosts.
  return `${row.serverId}\0${row.cwd}\0${row.factoryId}`;
}

function factoryOwnedAttention(row: FactorySidebarRow): string | null {
  if (row.status === "failed") return "failed";
  if (row.status === "waiting_for_provider" || row.status === "needs_attention") {
    // Permission waits already have an agent_attention notification with an exact agent target.
    if (!row.pendingDecisionId && row.attentionAgents.length > 0) return null;
    // Without the saved decision, a status alone does not tell us why this run is blocked.
    if (!row.pendingDecisionId || !row.pendingDecisionQuestion) return null;
    return `${row.status}\0${row.pendingDecisionId ?? ""}\0${row.pendingDecisionQuestion ?? ""}`;
  }
  // Running/forming rows with attentionAgents are owned by agent notifications.
  return null;
}

function notificationFor(row: FactorySidebarRow): FactoryAttentionNotification | null {
  if (!row.workspaceId || !factoryOwnedAttention(row)) return null;
  // OS text can appear on a lock screen. The saved question, project name, and
  // station label may contain private repository data; keep details in-app.
  const runKind = row.mode === "pull_request" ? "PR run" : "Factory run";
  let title = `${runKind} needs attention`;
  if (row.status === "failed") title = `${runKind} failed`;
  if (row.status === "waiting_for_provider") title = `${runKind} is waiting for a provider`;
  const body =
    row.status === "failed"
      ? "The run failed. Open Agent Squad for diagnostics."
      : (row.pendingDecisionId && decisionCauseCopy[row.pendingDecisionId]) ||
        "A saved Factory decision is waiting for you.";
  let factoryPanelId: "factory-floor" | "factory-pr" | undefined;
  if (row.mode === "pull_request") factoryPanelId = "factory-pr";
  if (row.mode === "greenfield_product") factoryPanelId = "factory-floor";
  return {
    title,
    body,
    data: {
      serverId: row.serverId,
      workspaceId: row.workspaceId,
      factoryId: row.factoryId,
      ...(factoryPanelId ? { factoryPanelId } : {}),
    },
  };
}

/** Advance only from complete saved-ledger reads. Never infer a stall from elapsed time. */
export function advanceFactoryAttentionNotifications(
  previous: FactoryAttentionNotificationState | null,
  summary: FactorySidebarHostSummary,
  connectionEpoch: number,
): {
  state: FactoryAttentionNotificationState;
  notifications: FactoryAttentionNotification[];
} {
  const state: FactoryAttentionNotificationState =
    previous?.connectionEpoch === connectionEpoch
      ? { ...previous, seen: new Map(previous.seen) }
      : { connectionEpoch, armed: false, seen: new Map() };
  if (summary.coverage !== "complete") {
    // A partial/offline scan cannot prove either a transition or a clear state.
    state.armed = false;
    return { state, notifications: [] };
  }

  const notifications: FactoryAttentionNotification[] = [];
  for (const row of summary.rows) {
    const key = factoryKey(row);
    const before = state.seen.get(key);
    if (before && row.revision < before.revision) continue;
    const attentionFingerprint = factoryOwnedAttention(row);
    if (
      state.armed &&
      attentionFingerprint &&
      (!before || before.attentionFingerprint !== attentionFingerprint) &&
      (!before || row.revision > before.revision)
    ) {
      const notification = notificationFor(row);
      if (notification) notifications.push(notification);
    }
    state.seen.set(key, { revision: row.revision, attentionFingerprint });
  }
  state.armed = true;
  return { state, notifications };
}
