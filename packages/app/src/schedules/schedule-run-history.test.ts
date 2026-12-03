import { describe, expect, it } from "vitest";
import type { ScheduleRun } from "@openkals/protocol/schedule/types";
import { presentScheduleRun, sortScheduleRunsNewestFirst } from "./schedule-run-history";

function run(overrides: Partial<ScheduleRun> = {}): ScheduleRun {
  return {
    id: "run-1",
    scheduledFor: "2026-09-05T10:00:00.000Z",
    startedAt: "2026-09-05T10:00:00.000Z",
    endedAt: "2026-09-05T10:01:00.000Z",
    status: "succeeded",
    agentId: null,
    output: "Started Factory on PR #42",
    error: null,
    ...overrides,
  };
}

describe("schedule run history", () => {
  it("shows newest runs first without mutating the server response", () => {
    const older = run({ id: "older", startedAt: "2026-09-04T10:00:00.000Z" });
    const newer = run({ id: "newer", startedAt: "2026-09-06T10:00:00.000Z" });
    const runs = [older, newer];

    expect(sortScheduleRunsNewestFirst(runs).map((entry) => entry.id)).toEqual(["newer", "older"]);
    expect(runs.map((entry) => entry.id)).toEqual(["older", "newer"]);
  });

  it("prioritizes an actionable failure over partial output", () => {
    expect(
      presentScheduleRun(
        run({ status: "failed", output: "Preparing", error: "Sign in with gh and retry" }),
      ),
    ).toEqual({
      label: "Failed",
      variant: "error",
      detail: "Sign in with gh and retry",
    });
  });

  it("keeps running and successful empty results legible", () => {
    expect(presentScheduleRun(run({ status: "running", endedAt: null, output: null }))).toEqual({
      label: "Running",
      variant: "warning",
      detail: "Run in progress",
    });
    expect(presentScheduleRun(run({ output: null }))).toEqual({
      label: "Succeeded",
      variant: "success",
      detail: "Run completed",
    });
  });
});
