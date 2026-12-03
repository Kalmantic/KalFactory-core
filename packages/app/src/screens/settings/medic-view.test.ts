import { describe, expect, it } from "vitest";
import { parseMedicView, splitModelRef } from "./medic-view";

const now = Date.parse("2026-11-09T12:00:00Z");

describe("Medic view", () => {
  it("reads Medic's files: switch, model, liveness and each run with its left-alone flag", () => {
    const view = parseMedicView(
      {
        config: {
          enabled: true,
          leaveAlone: ["factory_b"],
          model: "pi/minimax/MiniMax-M3.1-Flash",
        },
        heartbeat: { pid: 1, at: "2026-11-09T11:59:30Z" },
        state: {
          updatedAt: "2026-11-09T11:59:30Z",
          runs: [
            {
              factoryId: "factory_a",
              name: "greeting",
              state: "healing",
              line: "Medic resumed the run",
            },
            { factoryId: "factory_b", name: "dice", state: "left_alone", line: null },
            { factoryId: "factory_c", name: "odd", state: "something_new", line: null },
          ],
        },
      },
      now,
    );
    expect(view.running).toBe(true);
    expect(view.model).toBe("pi/minimax/MiniMax-M3.1-Flash");
    expect(view.runs.map((run) => [run.name, run.state, run.leftAlone])).toEqual([
      ["greeting", "healing", false],
      ["dice", "left_alone", true],
      ["odd", "healthy", false],
    ]);
  });

  it("says Medic is not running when it has not checked in for two minutes, and defaults to Automatic", () => {
    const view = parseMedicView(
      { config: {}, heartbeat: { at: "2026-11-09T11:55:00Z" }, state: null },
      now,
    );
    expect(view.running).toBe(false);
    expect(view.model).toBe("auto");
    expect(view.enabled).toBe(true);
  });

  it("reads which providers Medic reaches without the daemon, and nothing from an older Medic", () => {
    expect(parseMedicView({ state: { medic: {} } }, now).direct).toBeNull();
    const view = parseMedicView(
      {
        state: {
          medic: {
            direct: [
              {
                provider: "claude",
                label: "Claude",
                installed: true,
                signedIn: true,
                readOnlyMode: "plan",
                readOnlyModeLabel: "Plan",
                ready: true,
              },
              { provider: "acme", installed: false, signedIn: "maybe", problem: "unanswered" },
              { label: "no provider id" },
            ],
          },
        },
      },
      now,
    );
    expect(view.direct).toEqual([
      {
        provider: "claude",
        label: "Claude",
        installed: true,
        signedIn: true,
        readOnlyMode: "plan",
        readOnlyModeLabel: "Plan",
        problem: null,
        ready: true,
      },
      {
        provider: "acme",
        label: "acme",
        installed: false,
        signedIn: null,
        readOnlyMode: null,
        readOnlyModeLabel: null,
        problem: "unanswered",
        ready: false,
      },
    ]);
  });

  it("splits a model ref at the provider only", () => {
    expect(splitModelRef("pi/minimax/MiniMax-M3.1-Flash")).toEqual({
      providerId: "pi",
      modelId: "minimax/MiniMax-M3.1-Flash",
    });
    expect(splitModelRef("auto")).toBeNull();
  });
});
