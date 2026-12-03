import { describe, expect, it } from "vitest";
import {
  advanceFactoryAttentionNotifications,
  type FactoryAttentionNotificationState,
} from "./factory-attention-notifications";
import type { FactorySidebarHostSummary, FactorySidebarRow } from "./factory-sidebar-summary";

function row(overrides: Partial<FactorySidebarRow> = {}): FactorySidebarRow {
  return {
    serverId: "host-a",
    factoryId: "factory_alpha",
    workspaceId: "workspace-alpha",
    cwd: "/work/alpha",
    name: "Alpha",
    revision: 1,
    status: "running",
    mode: "greenfield_product",
    engineAttached: true,
    occupiesSlot: true,
    pendingDecisionId: null,
    pendingDecisionQuestion: null,
    stageLabel: "Implementation",
    lastActivityAt: null,
    attentionAgents: [],
    ...overrides,
  };
}

function summary(
  rows: FactorySidebarRow[],
  coverage: FactorySidebarHostSummary["coverage"] = "complete",
): FactorySidebarHostSummary {
  return { serverId: "host-a", rows, coverage, errorCount: 0 };
}

function advance(
  state: FactoryAttentionNotificationState | null,
  rows: FactorySidebarRow[],
  coverage: FactorySidebarHostSummary["coverage"] = "complete",
  epoch = 1,
) {
  return advanceFactoryAttentionNotifications(state, summary(rows, coverage), epoch);
}

describe("Factory attention OS notification policy", () => {
  it("arms on a complete baseline and names a later persisted PR decision once", () => {
    const baseline = advance(null, [row()]);
    expect(baseline.notifications).toEqual([]);
    const changed = advance(baseline.state, [
      row({
        revision: 2,
        status: "needs_attention",
        mode: "pull_request",
        pendingDecisionId: "accept_plan",
        pendingDecisionQuestion: "Clarify which ledger columns to export?",
      }),
    ]);
    expect(changed.notifications).toEqual([
      {
        title: "PR run needs attention",
        body: "A plan is waiting for your approval.",
        data: {
          serverId: "host-a",
          workspaceId: "workspace-alpha",
          factoryId: "factory_alpha",
          factoryPanelId: "factory-pr",
        },
      },
    ]);
    expect(
      advance(changed.state, [
        row({
          revision: 2,
          status: "needs_attention",
          mode: "pull_request",
          pendingDecisionId: "accept_plan",
          pendingDecisionQuestion: "Clarify which ledger columns to export?",
        }),
      ]).notifications,
    ).toEqual([]);
  });

  it("does not replay preexisting attention on startup, reconnect, or partial recovery", () => {
    const waiting = row({
      revision: 4,
      status: "waiting_for_provider",
      pendingDecisionId: "waiting_for_provider",
      pendingDecisionQuestion: "Provider sign-in is needed",
    });
    const initial = advance(null, [waiting]);
    expect(initial.notifications).toEqual([]);
    const partial = advance(initial.state, [waiting], "partial");
    expect(partial.notifications).toEqual([]);
    expect(advance(partial.state, [waiting]).notifications).toEqual([]);
    expect(advance(initial.state, [waiting], "complete", 2).notifications).toEqual([]);
  });

  it("notifies a newly observed failed greenfield run but does not repeat an unchanged blocker", () => {
    const baseline = advance(null, []);
    const failed = row({ status: "failed", mode: "greenfield_product", engineAttached: false });
    const first = advance(baseline.state, [failed]);
    expect(first.notifications[0]).toMatchObject({
      title: "Factory run failed",
      body: "The run failed. Open Agent Squad for diagnostics.",
      data: { factoryPanelId: "factory-floor" },
    });
    expect(advance(first.state, [failed]).notifications).toEqual([]);
    expect(advance(first.state, []).notifications).toEqual([]);
    expect(advance(first.state, [failed]).notifications).toEqual([]);
  });

  it("leaves agent-owned permission waits to the existing exact-agent notification", () => {
    const baseline = advance(null, [row()]);
    const permission = row({
      revision: 2,
      status: "running",
      attentionAgents: [{ agentId: "agent-1", stationId: "station-1", stationLabel: "Checker" }],
    });
    expect(advance(baseline.state, [permission]).notifications).toEqual([]);
  });

  it("does not notify an ambiguous attention status without a recorded cause", () => {
    const baseline = advance(null, [row()]);
    expect(
      advance(baseline.state, [row({ revision: 2, status: "needs_attention" })]).notifications,
    ).toEqual([]);
  });

  it("keeps host and repository identity separate and ignores stale revisions", () => {
    const baseline = advance(null, [row()]);
    const blocked = row({
      revision: 2,
      status: "needs_attention",
      pendingDecisionId: "station_failed",
      pendingDecisionQuestion: "Retry the Checker?",
    });
    const secondRepo = row({ ...blocked, cwd: "/work/beta", workspaceId: "workspace-beta" });
    const first = advance(baseline.state, [blocked, secondRepo]);
    expect(first.notifications).toHaveLength(2);
    expect(advance(first.state, [row({ revision: 1 })]).notifications).toEqual([]);
  });

  it("does not invent a PR panel or send a dead-end notification without a workspace", () => {
    const baseline = advance(null, []);
    const unknownMode = row({ revision: 2, status: "failed", mode: null });
    const result = advance(baseline.state, [
      unknownMode,
      row({
        cwd: "/work/no-workspace",
        workspaceId: null,
        status: "failed",
      }),
    ]);
    expect(result.notifications).toHaveLength(1);
    expect(result.notifications[0]?.data.factoryPanelId).toBeUndefined();
  });

  it("keeps saved question, project, and station secrets off the lock-screen notification", () => {
    const baseline = advance(null, [row()]);
    const changed = advance(baseline.state, [
      row({
        revision: 2,
        status: "needs_attention",
        name: "SECRET_REPO_NAME",
        stageLabel: "SECRET_STATION_NAME",
        pendingDecisionId: "review_exhausted",
        pendingDecisionQuestion: "SECRET_PRIVATE_TOKEN_123 needs a review decision",
      }),
    ]);
    const notification = changed.notifications[0];
    expect(notification).toBeDefined();
    expect(`${notification?.title} ${notification?.body}`).not.toMatch(/SECRET_/);
    expect(notification?.body).toBe("Review retries are exhausted and need your decision.");
  });
});
