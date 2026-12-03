import { describe, expect, it, vi } from "vitest";
import {
  buildFactoryPrepareInput,
  factoryRunName,
  factoryRunTitle,
  launchFactoryRun,
  readPrepareJobResult,
} from "./factory-run-launch";

const CWD = "/Users/k/Projects/acme";

describe("factory run launch", () => {
  it("names an unnamed run from the goal in at most 16 characters", () => {
    expect(
      factoryRunName(
        "Build me a tool: a single-page click counter (index.html, no dependencies) with + and reset buttons.",
      ),
    ).toBe("click-counter");
    expect(factoryRunName("build me an app that tracks daily wins")).toBe("tracks-daily");
    expect(factoryRunName("Create a recipe planner for families")?.length ?? 0).toBeLessThanOrEqual(
      16,
    );
    expect(factoryRunName("https://example.com")).toBeNull();
  });

  it("names the run from the first line of the message", () => {
    expect(factoryRunTitle("build me an app\nthat tracks daily wins")).toBe("build me an app");
  });

  it("prepares a Factory run in the project the conversation is in", () => {
    const prepared = buildFactoryPrepareInput(
      {
        mode: "factory",
        text: "build me an app that tracks daily wins",
        cwd: CWD,
        remoteUrl: null,
        projectId: "prj_acme",
        documents: [],
      },
      "req-1",
    );
    expect(prepared).toMatchObject({
      requestId: "req-1",
      shortGoal: "build me an app that tracks daily wins",
      project: { kind: "existing", cwd: CWD, projectId: "prj_acme" },
    });
  });

  it("prepares a pull request run from the pasted pull request link", () => {
    const prepared = buildFactoryPrepareInput(
      {
        mode: "pr",
        text: "fix the checkout https://github.com/acme/repo/pull/12",
        cwd: CWD,
        remoteUrl: "https://github.com/acme/repo.git",
        projectId: "prj_acme",
        documents: [],
      },
      "req-2",
    );
    expect(prepared).toMatchObject({
      project: {
        kind: "pull_request",
        cwd: CWD,
        projectId: "prj_acme",
        pullRequest: { number: 12 },
      },
    });
  });

  it("names a pull request run after the pull request, not its link", () => {
    expect(factoryRunTitle("https://github.com/acme/repo/pull/12 check the totals")).toBe(
      "check the totals",
    );
    const prepared = buildFactoryPrepareInput(
      {
        mode: "pr",
        text: "https://github.com/acme/repo/pull/12",
        cwd: CWD,
        remoteUrl: "https://github.com/acme/repo.git",
        projectId: "prj_acme",
        documents: [],
        pullRequest: {
          number: 12,
          title: "Fix checkout totals",
          url: "https://github.com/acme/repo/pull/12",
        },
      },
      "req-title",
    );
    expect(prepared).toMatchObject({ title: "Fix checkout totals (#12)" });
  });

  it("starts a pull request run from a pull request attached in the composer", () => {
    const prepared = buildFactoryPrepareInput(
      {
        mode: "pr",
        text: "make sure the totals add up",
        cwd: CWD,
        remoteUrl: null,
        projectId: "prj_acme",
        documents: [],
        pullRequest: { number: 7, title: "Totals", url: "https://github.com/acme/repo/pull/7" },
      },
      "req-attached",
    );
    expect(prepared).toMatchObject({
      title: "Totals (#7)",
      project: { kind: "pull_request", pullRequest: { number: 7, title: "Totals" } },
    });
  });

  it("asks the planner to use the model the composer selected", () => {
    const prepared = buildFactoryPrepareInput(
      {
        mode: "factory",
        text: "build me a tiny counter app",
        cwd: CWD,
        remoteUrl: null,
        projectId: null,
        documents: [],
        plannerBinding: "claude/claude-haiku-4-5",
      },
      "req-planner",
    );
    expect(prepared).toMatchObject({ preferredPlannerProvider: "claude/claude-haiku-4-5" });
  });

  it("refuses a pull request run without a link or a project", () => {
    expect(
      buildFactoryPrepareInput(
        {
          mode: "pr",
          text: "fix the checkout",
          cwd: CWD,
          remoteUrl: null,
          projectId: "prj_acme",
          documents: [],
        },
        "req-3",
      ),
    ).toHaveProperty("error");
    expect(
      buildFactoryPrepareInput(
        {
          mode: "pr",
          text: "fix https://github.com/acme/repo/pull/12",
          cwd: CWD,
          remoteUrl: null,
          projectId: null,
          documents: [],
        },
        "req-4",
      ),
    ).toHaveProperty("error");
  });

  it("reads a finished preparation job", () => {
    expect(
      readPrepareJobResult({
        ok: true,
        status: "complete",
        result: { ok: true, workspaceId: "wks_intake" },
      }),
    ).toEqual({ ok: true, code: null, message: null, workspaceId: "wks_intake" });
    expect(
      readPrepareJobResult({ ok: true, status: "failed", message: "no pull request" }),
    ).toMatchObject({ ok: false, message: "no pull request" });
  });

  it("waits for the background preparation and returns its workspace", async () => {
    const invokePluginRpc = vi.fn(async (_pluginId: string, method: string) => {
      if (method === "factory.intake.prepare_start") {
        return { ok: true, status: "pending", result: null };
      }
      return { ok: true, status: "complete", result: { ok: true, workspaceId: "wks_intake" } };
    });
    const result = await launchFactoryRun(
      {
        mode: "factory",
        text: "build me an app",
        cwd: CWD,
        remoteUrl: null,
        projectId: "prj_acme",
        documents: [],
      },
      { invokePluginRpc },
      { requestId: "req-5", sleep: async () => undefined },
    );
    expect(result).toMatchObject({ ok: true, workspaceId: "wks_intake" });
    expect(invokePluginRpc).toHaveBeenCalledWith(
      "software-factory",
      "factory.intake.prepare_start",
      expect.objectContaining({ requestId: "req-5" }),
    );
  });

  it("reports a preparation that failed instead of pretending it started", async () => {
    const invokePluginRpc = vi.fn(async () => ({
      ok: true,
      status: "failed",
      message: "The project directory is gone.",
    }));
    const result = await launchFactoryRun(
      {
        mode: "factory",
        text: "build me an app",
        cwd: CWD,
        remoteUrl: null,
        projectId: "prj_acme",
        documents: [],
      },
      { invokePluginRpc },
      { requestId: "req-6", sleep: async () => undefined },
    );
    expect(result).toMatchObject({ ok: false, message: "The project directory is gone." });
  });
});
