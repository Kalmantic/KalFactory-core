import { describe, expect, it } from "vitest";
import { createEstimateBook, ESTIMATES_HEADER, type TrackedRun } from "./estimates.js";
import type { RunHealth, RunRef } from "./types.js";

const MINUTE = 60_000;
const start = Date.parse("2026-11-09T12:00:00Z");
const run: RunRef = {
  factoryId: "factory_a",
  cwd: "/p/a",
  workspaceId: "wks_a",
  name: "greeting",
  status: "running",
  lastActivityAt: null,
};

function health(spentMaker: number, spentChecker: number, remaining: number | null): RunHealth {
  return {
    factoryId: "factory_a",
    revision: 1,
    activityRevision: 1,
    status: "running",
    engineAttached: true,
    decision: null,
    failure: null,
    providerOptions: [],
    mode: "greenfield_product",
    startedAt: new Date(start).toISOString(),
    estimateMinutes: remaining,
    observedAt: new Date(start).toISOString(),
    stations: [
      {
        id: "station_maker",
        role: "implementation",
        label: "Kai",
        status: "started",
        agentId: null,
        agentActivity: "running",
        controlState: null,
        generation: 1,
        provider: null,
        startedAt: null,
        remainingMinutes: 15,
        spentMinutes: spentMaker,
      },
      {
        id: "station_checker",
        role: "checking",
        label: "Noor",
        status: "queued",
        agentId: null,
        agentActivity: null,
        controlState: null,
        generation: 1,
        provider: null,
        startedAt: null,
        remainingMinutes: 15,
        spentMinutes: spentChecker,
      },
    ],
  };
}

function memoryStore() {
  let saved: Record<string, TrackedRun> = {};
  let table = "";
  return {
    store: {
      load: async () => structuredClone(saved),
      save: async (runs: Record<string, TrackedRun>) => void (saved = structuredClone(runs)),
      appendRow: async (row: string, header: string) => void (table += table ? row : header + row),
    },
    table: () => table,
  };
}

describe("estimated against actual time", () => {
  it("writes one row per finished run with its first estimate, wall time and station times", async () => {
    let clock = start;
    const memory = memoryStore();
    const book = createEstimateBook({ store: memory.store, now: () => clock });
    await book.observe(run, health(0, 0, 30));
    clock += 20 * MINUTE;
    await book.observe(run, health(16, 0, 12));
    await book.healed("factory_a");
    clock += 25 * MINUTE;
    // A Medic restart keeps what it saw: the book comes back from its store.
    const again = createEstimateBook({ store: memory.store, now: () => clock });
    await again.finish({ ...run, status: "verified" }, health(16, 17, 0));
    const table = memory.table();
    expect(table.startsWith(ESTIMATES_HEADER)).toBe(true);
    expect(table).toContain(
      "| 2026-11-09 12:45 | greeting | new | verified | 30 | 28 | 45 | 33 | 1.50 | Kai 15 → 16, Noor 15 → 17 | 1 |",
    );
    expect(await again.tracks("factory_a")).toBe(false);
  });
});
