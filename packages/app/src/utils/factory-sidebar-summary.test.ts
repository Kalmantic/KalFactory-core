import { describe, expect, it } from "vitest";
import {
  factorySidebarCapableHostIds,
  factorySidebarAttention,
  factorySidebarCounts,
  parseFactorySidebarSummary,
  scopeFactorySidebarSummaries,
  sortFactorySidebarRows,
  type FactorySidebarRow,
} from "./factory-sidebar-summary";

function row(overrides: Partial<FactorySidebarRow> = {}): FactorySidebarRow {
  return {
    serverId: "host-a",
    factoryId: "factory_alpha",
    workspaceId: "workspace-alpha",
    cwd: "/work/alpha",
    name: "Alpha",
    revision: 3,
    status: "running",
    engineAttached: true,
    occupiesSlot: true,
    pendingDecisionId: null,
    pendingDecisionQuestion: null,
    stageLabel: "Build",
    lastActivityAt: null,
    attentionAgents: [],
    ...overrides,
  };
}

describe("Factory sidebar summary", () => {
  it("keeps old plugin bundles on ordinary navigation and respects host filters", () => {
    const plugins = [
      { id: "software-factory", serverId: "old-host", surfaces: [{ id: "floor" }] },
      { id: "software-factory", serverId: "host-a", surfaces: [{ id: "attention" }] },
      { id: "software-factory", serverId: "host-b", surfaces: [{ id: "attention" }] },
    ];
    expect(factorySidebarCapableHostIds(plugins, ["old-host"])).toEqual([]);
    expect(factorySidebarCapableHostIds(plugins, ["host-b"])).toEqual(["host-b"]);
    expect(factorySidebarCapableHostIds(plugins, ["unrelated-host"])).toEqual([]);
    expect(factorySidebarCapableHostIds(plugins, [])).toEqual(["host-a", "host-b"]);
  });

  it("accepts only the versioned plugin contract and deduplicates revisions per host", () => {
    const summary = parseFactorySidebarSummary(
      {
        schemaVersion: 1,
        coverage: "complete",
        observedAt: "2026-10-08T00:00:00.000Z",
        rows: [row({ revision: 2 }), row({ revision: 3, name: "Updated" })],
        errors: [],
      },
      "host-a",
    );
    expect(summary).toMatchObject({
      serverId: "host-a",
      coverage: "complete",
      rows: [{ factoryId: "factory_alpha", name: "Updated", revision: 3 }],
      errorCount: 0,
    });
    expect(parseFactorySidebarSummary({ schemaVersion: 2, rows: [] }, "host-a")).toEqual({
      serverId: "host-a",
      coverage: "unavailable",
      rows: [],
      errorCount: 1,
    });
  });

  it("keeps an older sidebar row without agent targets compatible", () => {
    const { attentionAgents: _absent, ...olderRow } = row();
    const summary = parseFactorySidebarSummary(
      {
        schemaVersion: 1,
        coverage: "complete",
        observedAt: "2026-10-08T00:00:00.000Z",
        rows: [olderRow],
        errors: [],
      },
      "host-a",
    );
    expect(summary.coverage).toBe("complete");
    expect(summary.rows[0]?.attentionAgents).toEqual([]);
  });

  it("parses the optional PR/build mode and rejects an unknown flow", () => {
    const base = {
      schemaVersion: 1,
      coverage: "complete",
      observedAt: "2026-10-08T00:00:00.000Z",
      errors: [],
    };
    const pr = parseFactorySidebarSummary(
      { ...base, rows: [row({ mode: "pull_request" })] },
      "host-a",
    );
    expect(pr.rows[0]?.mode).toBe("pull_request");
    const malformed = parseFactorySidebarSummary(
      { ...base, rows: [{ ...row(), mode: "guess" }] },
      "host-a",
    );
    expect(malformed.coverage).toBe("partial");
  });

  it("keeps the same Factory ID from different repositories on one host", () => {
    const first = row({ cwd: "/work/alpha", workspaceId: "workspace-alpha" });
    const second = row({ cwd: "/work/beta", workspaceId: "workspace-beta", name: "Beta" });
    const summary = parseFactorySidebarSummary(
      {
        schemaVersion: 1,
        coverage: "complete",
        observedAt: "2026-10-08T00:00:00.000Z",
        rows: [first, second],
        errors: [],
      },
      "host-a",
    );

    expect(summary.rows.map((item) => [item.cwd, item.factoryId])).toEqual([
      ["/work/alpha", "factory_alpha"],
      ["/work/beta", "factory_alpha"],
    ]);
    expect(factorySidebarCounts([summary]).running).toBe(2);
  });

  it("narrows explicit project scope without misclassifying another host's run as missing", () => {
    const hostA = {
      serverId: "host-a",
      coverage: "complete" as const,
      rows: [row({ workspaceId: "workspace-alpha" })],
      errorCount: 0,
    };
    const hostB = {
      serverId: "host-b",
      coverage: "complete" as const,
      rows: [row({ serverId: "host-b", workspaceId: "workspace-beta" })],
      errorCount: 0,
    };
    const scoped = scopeFactorySidebarSummaries(
      [hostA, hostB],
      new Set(["host-b:workspace-beta"]),
      true,
    );
    expect(scoped.flatMap((summary) => summary.rows).map((item) => item.serverId)).toEqual([
      "host-b",
    ]);
    expect(factorySidebarCounts(scoped).running).toBe(1);
    expect(scopeFactorySidebarSummaries([hostA, hostB], new Set(), false)).toEqual([hostA, hostB]);
  });

  it("does not turn malformed or partial data into a false zero", () => {
    const partial = parseFactorySidebarSummary(
      {
        schemaVersion: 1,
        coverage: "complete",
        observedAt: "2026-10-08T00:00:00.000Z",
        rows: [row(), { factoryId: "bad" }],
        errors: [],
      },
      "host-a",
    );
    expect(partial.coverage).toBe("partial");
    expect(partial.rows).toHaveLength(1);
    expect(factorySidebarCounts([partial])).toEqual({
      coverage: "partial",
      needsAttention: null,
      waitingOnApproval: null,
      blocked: null,
      running: null,
    });
    expect(factorySidebarCounts([]).coverage).toBe("unavailable");
  });

  it("downgrades contradictory coverage and rejects missing error metadata", () => {
    const base = {
      schemaVersion: 1,
      coverage: "complete",
      observedAt: "2026-10-08T00:00:00.000Z",
      rows: [row()],
    };
    const contradictory = parseFactorySidebarSummary(
      {
        ...base,
        errors: [
          {
            cwd: "/work/alpha",
            factoryId: "factory_alpha",
            code: "overlay_unavailable",
            message: "Missing",
          },
        ],
      },
      "host-a",
    );
    expect(contradictory.coverage).toBe("partial");
    expect(factorySidebarCounts([contradictory]).running).toBeNull();
    expect(parseFactorySidebarSummary(base, "host-a").coverage).toBe("unavailable");
  });

  it("rejects a claimed live slot without an attached engine", () => {
    const inconsistent = parseFactorySidebarSummary(
      {
        schemaVersion: 1,
        coverage: "complete",
        observedAt: "2026-10-08T00:00:00.000Z",
        rows: [row({ engineAttached: false, occupiesSlot: true })],
        errors: [],
      },
      "host-a",
    );
    expect(inconsistent.coverage).toBe("partial");
    expect(inconsistent.rows).toEqual([]);
    expect(factorySidebarCounts([inconsistent]).running).toBeNull();
  });

  it("keeps approval and blocked categories mutually exclusive and excludes stopped decisions", () => {
    const approval = row({
      status: "needs_attention",
      pendingDecisionId: "accept_plan",
    });
    const blocked = row({
      factoryId: "factory_beta",
      status: "needs_attention",
      pendingDecisionId: "station_failed",
    });
    const other = row({
      factoryId: "factory_gamma",
      status: "needs_attention",
      pendingDecisionId: "unrecognized_future_decision",
    });
    const archived = row({
      factoryId: "factory_delta",
      status: "archived",
      pendingDecisionId: "archived_restart",
    });
    expect([approval, blocked, other, archived].map(factorySidebarAttention)).toEqual([
      "approval",
      "blocked",
      "other",
      null,
    ]);
    expect(
      factorySidebarCounts([
        {
          serverId: "host-a",
          coverage: "complete",
          rows: [approval, blocked, other, archived],
          errorCount: 0,
        },
      ]),
    ).toEqual({
      coverage: "complete",
      needsAttention: 3,
      waitingOnApproval: 1,
      blocked: 1,
      running: 0,
    });
  });

  it("puts attention first without presenting a fabricated activity timestamp", () => {
    const sorted = sortFactorySidebarRows([
      row({ factoryId: "factory_done", name: "Done", status: "verified" }),
      row({ factoryId: "factory_work", name: "Working" }),
      row({
        factoryId: "factory_blocked",
        name: "Blocked",
        status: "needs_attention",
        pendingDecisionId: "station_failed",
      }),
    ]);
    expect(sorted.map((item) => item.name)).toEqual(["Blocked", "Working", "Done"]);
    expect(sorted.every((item) => item.lastActivityAt === null)).toBe(true);
  });

  it("does not count a persisted running status as live after engine detach", () => {
    const detached = row({ engineAttached: false, occupiesSlot: false });
    const live = row({ factoryId: "factory_live", engineAttached: true, occupiesSlot: true });
    const counts = factorySidebarCounts([
      { serverId: "host-a", coverage: "complete", rows: [detached, live], errorCount: 0 },
    ]);
    expect(counts.running).toBe(1);
    expect(sortFactorySidebarRows([detached, live])[0]?.factoryId).toBe("factory_live");
  });

  it("counts a running Factory with a verified agent wait as attention and rejects malformed targets", () => {
    const waiting = row({
      occupiesSlot: false,
      attentionAgents: [
        { agentId: "agent_maker", stationId: "station_maker", stationLabel: "Implementation" },
      ],
    });
    const summary = parseFactorySidebarSummary(
      {
        schemaVersion: 1,
        coverage: "complete",
        observedAt: "2026-10-08T00:00:00.000Z",
        rows: [waiting],
        errors: [],
      },
      "host-a",
    );
    expect(factorySidebarAttention(summary.rows[0]!)).toBe("other");
    expect(factorySidebarCounts([summary])).toMatchObject({
      coverage: "complete",
      needsAttention: 1,
      running: 0,
    });
    expect(sortFactorySidebarRows([row({ name: "Working" }), summary.rows[0]!])[0]).toEqual(
      summary.rows[0],
    );

    const malformed = parseFactorySidebarSummary(
      {
        schemaVersion: 1,
        coverage: "complete",
        observedAt: "2026-10-08T00:00:00.000Z",
        rows: [{ ...waiting, attentionAgents: [{ agentId: "wrong" }] }],
        errors: [],
      },
      "host-a",
    );
    expect(malformed.coverage).toBe("partial");
    expect(factorySidebarCounts([malformed]).needsAttention).toBeNull();
  });
});
