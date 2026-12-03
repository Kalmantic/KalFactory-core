import { describe, expect, test } from "vitest";
import {
  getWorkingPathPhase,
  getWorkingPathState,
  selectWorkingPathPhase,
  WORKING_PATH_PHASE_COUNT,
  WORKING_PATH_STATIC_PHASE,
} from "./working-path-state";

describe("working path state", () => {
  test("advances through twelve wall-clock-aligned pulse phases every 1.8 seconds", () => {
    const sampleTimes = [0, 149, 150, 899, 900, 1649, 1650, 1799, 1800];

    expect(sampleTimes.map(getWorkingPathPhase)).toEqual([0, 0, 1, 5, 6, 10, 11, 11, 0]);
  });

  test("keeps a static active ring for reduced motion", () => {
    expect(selectWorkingPathPhase({ nowMs: 0, reduceMotion: true })).toBe(
      WORKING_PATH_STATIC_PHASE,
    );
    expect(selectWorkingPathPhase({ nowMs: 1440, reduceMotion: true })).toBe(
      WORKING_PATH_STATIC_PHASE,
    );
    expect(getWorkingPathState(WORKING_PATH_STATIC_PHASE)).toEqual({
      nodes: ["complete", "signal", "queued"],
      rails: ["complete", "queued"],
      activeHalo: { opacity: 0.5, scale: 1 },
    });
  });

  test("keeps segment meaning fixed while only the active halo pulses", () => {
    const states = Array.from({ length: WORKING_PATH_PHASE_COUNT }, (_, phase) =>
      getWorkingPathState(phase as Parameters<typeof getWorkingPathState>[0]),
    );

    for (const state of states) {
      expect(state.nodes).toEqual(["complete", "signal", "queued"]);
      expect(state.rails).toEqual(["complete", "queued"]);
    }

    expect(states[0]?.activeHalo).toEqual({ opacity: 0.5, scale: 1 });
    expect(states[6]?.activeHalo.opacity).toBeCloseTo(0.12);
    expect(states[6]?.activeHalo.scale).toBeCloseTo(1.35);
  });
});
