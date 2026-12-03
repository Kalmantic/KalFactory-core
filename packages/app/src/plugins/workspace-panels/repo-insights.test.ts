import { describe, expect, it, vi } from "vitest";
import { createWorkspaceRepoInsights } from "./repo-insights";

const result = {
  state: "ready",
  generatedAt: 1,
  coverage: {
    sessions: 2,
    scannedRepo: true,
    windowDays: 30,
    maxSessionsPerSource: 80,
    sources: ["Claude Code", "Codex", "Cursor"],
    caveat: "OpenCode sessions are not included.",
  },
  readiness: { score: 80, checks: [{ label: "Tests", pass: true, note: "Found" }] },
  findings: [],
  error: null,
};

describe("workspace-scoped AIDA bridge", () => {
  it("retains the bounded AIDA explanations and coverage facts instead of stripping them", async () => {
    const detailed = {
      ...result,
      analysis: {
        version: 1,
        totalFindings: 9,
        totalReadinessChecks: 8,
        warningCount: 1,
        warnings: [{ source: "cursor", kind: "unavailable", count: 1 }],
        sourceSessions: [{ source: "codex", sessions: 2 }],
      },
      findings: [
        {
          ruleId: "practices/loop",
          lens: "practices",
          severity: "high",
          title: "Repeated failed attempts",
          recommendation: "Check the failure before retrying.",
          costLabel: "2 min, 4 times",
          detail: "The same unsuccessful tool call was repeated four times.",
          impact: "Repeated attempts consumed context without new evidence.",
          disclaimer: null,
          cost: { occurrences: 4, sessions: 2, wastedMs: 120000 },
          lastSeen: 1700000000000,
        },
      ],
    };
    const insights = createWorkspaceRepoInsights(
      { invokePluginRpc: async () => detailed },
      "/repo/pr-worktree",
    );
    await expect(insights.status()).resolves.toEqual(detailed);
  });

  it("uses the bound workspace path and only the Profiler RPCs", async () => {
    const invokePluginRpc = vi.fn(async () => result);
    const insights = createWorkspaceRepoInsights({ invokePluginRpc }, "/repo/pr-worktree");
    await expect(insights.start()).resolves.toMatchObject({ state: "ready" });
    await expect(insights.start({ refresh: true })).resolves.toMatchObject({ state: "ready" });
    await expect(insights.status()).resolves.toMatchObject({ state: "ready" });
    expect(invokePluginRpc.mock.calls).toEqual([
      ["profiler", "profiler.repo_insights.start.request", { cwd: "/repo/pr-worktree" }],
      [
        "profiler",
        "profiler.repo_insights.start.request",
        { cwd: "/repo/pr-worktree", refresh: true },
      ],
      ["profiler", "profiler.repo_insights.status.request", { cwd: "/repo/pr-worktree" }],
    ]);
  });

  it("rejects empty paths and malformed plugin output", async () => {
    expect(() => createWorkspaceRepoInsights({ invokePluginRpc: vi.fn() }, " ")).toThrow();
    const insights = createWorkspaceRepoInsights(
      { invokePluginRpc: vi.fn(async () => ({ ...result, state: "unknown" })) },
      "/repo",
    );
    await expect(insights.start()).rejects.toThrow();
  });

  it("rejects unsupported detail versions, invalid costs and contradictory coverage", async () => {
    const analysis = {
      version: 1,
      totalFindings: 0,
      totalReadinessChecks: 1,
      warningCount: 0,
      warnings: [],
      sourceSessions: [],
    };
    const invalidReports = [
      { ...result, analysis: { ...analysis, sourceSessions: [{ source: "codex", sessions: 3 }] } },
      { ...result, analysis: { ...analysis, version: 2 } },
      { ...result, analysis: { ...analysis, totalReadinessChecks: 0 } },
      { ...result, analysis: { ...analysis, warningCount: 1 } },
      {
        ...result,
        analysis: { ...analysis, sourceSessions: [{ source: "unknown", sessions: 1 }] },
      },
      {
        ...result,
        analysis: {
          ...analysis,
          sourceSessions: [
            { source: "codex", sessions: 1 },
            { source: "codex", sessions: 1 },
          ],
        },
      },
      {
        ...result,
        analysis: { ...analysis, warnings: [{ source: null, kind: "unreadable", count: -1 }] },
      },
      {
        ...result,
        findings: [
          {
            ruleId: "test",
            lens: "practices",
            severity: "high",
            title: "Test",
            recommendation: "Check",
            costLabel: "Unknown",
            cost: { occurrences: 1, sessions: 1, wastedMs: -1 },
          },
        ],
      },
    ];
    for (const invalidReport of invalidReports) {
      const insights = createWorkspaceRepoInsights(
        { invokePluginRpc: async () => invalidReport },
        "/repo",
      );
      await expect(insights.start()).rejects.toThrow();
    }
  });
});
