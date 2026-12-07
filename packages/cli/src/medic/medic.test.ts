import { describe, expect, it, vi } from "vitest";
import type { DirectPorts } from "./direct.js";
import {
  createMedic,
  PROGRESS_WINDOW_MS,
  SETTLE_MS,
  type MedicDeps,
  type MedicPorts,
} from "./medic.js";
import { directReach, directReadiness, resolveHealerModel } from "./model.js";
import { diagnose } from "./rules.js";
import type {
  DirectProviderFacts,
  LedgerEntry,
  MedicConfig,
  MedicState,
  RunHealth,
  RunRef,
} from "./types.js";

const MINUTE = 60_000;
const run: RunRef = {
  factoryId: "factory_a",
  cwd: "/p/a",
  workspaceId: "wks_a",
  name: "greeting",
  status: "running",
  lastActivityAt: "2026-11-09T11:55:00Z",
};

function health(overrides: Partial<RunHealth> = {}): RunHealth {
  return {
    factoryId: "factory_a",
    revision: 3,
    activityRevision: 10,
    status: "running",
    engineAttached: true,
    decision: null,
    failure: null,
    stations: [
      {
        id: "station_maker",
        role: "implementation",
        label: "Kai",
        status: "completed",
        agentId: "a1",
        agentActivity: "finished",
        controlState: null,
        generation: 1,
        provider: "pi/minimax/MiniMax-M3.1-Flash",
        startedAt: null,
        remainingMinutes: 0,
      },
      {
        id: "station_checker",
        role: "checking",
        label: "Noor",
        status: "started",
        agentId: "a2",
        agentActivity: "running",
        controlState: null,
        generation: 2,
        provider: "codex/gpt-6-luna",
        startedAt: null,
        remainingMinutes: 5,
      },
    ],
    providerOptions: ["codex/gpt-6-luna", "pi/zai/glm-5.3-flash"],
    observedAt: "2026-11-09T12:00:00Z",
    ...overrides,
  };
}

function harness(
  initial: RunHealth,
  config: MedicConfig = { enabled: true, leaveAlone: [], model: "auto", healAfterSeconds: 360 },
  extra: Pick<MedicDeps, "direct" | "daemonLog" | "history"> = {},
) {
  let clock = Date.parse("2026-11-09T12:00:00Z");
  let current = initial;
  const ledger: LedgerEntry[] = [];
  const states: MedicState[] = [];
  const notify = vi.fn();
  const ports = {
    daemonAnswers: vi.fn(async () => true),
    listRuns: vi.fn(async () => [run]),
    health: vi.fn(async () => current),
    factoryPlugin: vi.fn(async () => "running" as const),
    providers: vi.fn(async () => [
      {
        provider: "pi",
        ready: true,
        defaultModel: "minimax/MiniMax-M3.1-Flash",
        models: ["minimax/MiniMax-M3.1-Flash"],
      },
    ]),
    reloadFactoryPlugin: vi.fn(async () => {}),
    storageSuggestions: vi.fn(async () => ({ count: 2, bytes: 3 * 1024 ** 3 })),
    startHealer: vi.fn(async () => "agent_healer"),
    healerAnswer: vi.fn(
      async (): Promise<{ text: string | null; problem: string | null }> => ({
        text: null,
        problem: "empty",
      }),
    ),
    command: vi.fn(async () => ({ ok: true, code: null, message: null })),
    stationControl: vi.fn(async () => ({ ok: true, code: null, message: null })),
    record: vi.fn(async () => {}),
  } satisfies MedicPorts;
  const medic = createMedic({
    ports,
    notify,
    now: () => clock,
    pid: 1,
    sleep: async () => {},
    store: {
      readConfig: async () => config,
      append: async (entry) => void ledger.push(entry),
      writeState: async (state) => void states.push(state),
      writeHeartbeat: async () => {},
    },
    ...extra,
  });
  return {
    ports,
    notify,
    ledger,
    states,
    set: (next: RunHealth) => (current = next),
    advance: (ms: number) => (clock += ms),
    check: () => medic.check(),
    lastRow: () => states.at(-1)?.runs[0],
    asks: () =>
      notify.mock.calls
        .map(([ask]) => ask)
        .filter((ask) => ask.kind === "ask" && ask.factoryId === "factory_a"),
  };
}

const failedChecker = (code: string) =>
  health({
    status: "needs_attention",
    decision: { id: "station_failed", optionIds: ["retry", "stop"] },
    failure: { stationId: "station_checker", role: "checking", code, message: "failed" },
  });

const HAIKU_READ_ONLY = {
  provider: "claude",
  ready: true,
  defaultModel: "claude-haiku-4-5",
  models: ["claude-haiku-4-5"],
  readOnlyMode: "plan",
};

const waitingForProvider = (providerOptions: string[]) =>
  health({
    status: "waiting_for_provider",
    decision: { id: "waiting_for_provider", optionIds: ["retry", "stop"] },
    providerOptions,
  });

function commandKinds(h: ReturnType<typeof harness>): string[] {
  return h.ports.command.mock.calls.map((call) => String(call[1]));
}

/**
 * Checks until the waiting rule has tried its heals and found nothing moved after either, or
 * until `done` holds.
 */
async function exhaustRules(
  h: ReturnType<typeof harness>,
  done: () => boolean = () => false,
): Promise<void> {
  for (let step = 0; step < 6 && !done(); step += 1) {
    await h.check();
    await new Promise((settled) => setTimeout(settled, 0));
    h.advance(PROGRESS_WINDOW_MS);
  }
}

describe("rule table", () => {
  it("sorts a Checker protocol mistake before a generic station failure", () => {
    expect(diagnose(failedChecker("host_verification_request_exhausted"))?.rule.id).toBe(
      "checker_protocol",
    );
    expect(diagnose(failedChecker("worker_crashed"))?.rule.id).toBe("station_failed_retryable");
  });

  it("names the station a station rule matched", () => {
    const stalled = health();
    stalled.stations[1]!.agentActivity = "missing";
    const found = diagnose(stalled);
    expect(found?.rule.id).toBe("agent_gone");
    expect(found?.stationId).toBe("station_checker");
  });

  it("leaves plan approval to you", () => {
    expect(
      diagnose(health({ decision: { id: "accept_plan", optionIds: ["accept_plan"] } })),
    ).toBeNull();
  });
});

describe("medic", () => {
  it("lets the Factory's own re-attach go first, then resumes a detached run and checks it moved", async () => {
    const h = harness(health({ engineAttached: false }));
    await h.check();
    expect(h.ports.command).not.toHaveBeenCalled();
    h.advance(7 * MINUTE);
    await h.check();
    expect(h.ports.command).toHaveBeenCalledWith(run, "resume", 3);
    expect(h.lastRow()?.state).toBe("healing");
    h.set(health({ engineAttached: true, activityRevision: 11 }));
    h.advance(MINUTE);
    await h.check();
    expect(h.ledger.some((entry) => entry.outcome === "healed")).toBe(true);
    expect(h.lastRow()?.state).toBe("healthy");
    expect(h.ports.record).toHaveBeenCalledWith(run, expect.objectContaining({ state: "healed" }));
  });

  it("retries the Checker once, then asks with what it tried", async () => {
    const h = harness(failedChecker("host_verification_request_exhausted"));
    await h.check();
    expect(h.ports.command).toHaveBeenCalledWith(run, "accept_plan", 3, 10);
    h.advance(SETTLE_MS);
    await h.check();
    await h.check();
    expect(h.ports.command).toHaveBeenCalledTimes(1);
    expect(h.asks()).toHaveLength(1);
    expect(h.asks()[0]!.body).toContain("Medic tried: retried Noor");
    expect(h.lastRow()?.state).toBe("needs_you");
    await h.check();
    expect(h.asks()).toHaveLength(1);
  });

  it("switches a refused station to the next provider it has not tried, then retries", async () => {
    const h = harness(failedChecker("provider_quota_exhausted"));
    h.advance(0);
    await h.check();
    h.advance(MINUTE);
    await h.check();
    expect(h.ports.stationControl).toHaveBeenCalledWith(
      run,
      expect.objectContaining({ kind: "switch_provider", provider: "pi/zai/glm-5.3-flash" }),
    );
    h.advance(SETTLE_MS);
    await h.check();
    expect(h.ports.command).toHaveBeenCalledWith(run, "accept_plan", 3, 10);
  });

  it("names the saved checkpoint's progress in a Retry, which a stopped run requires", async () => {
    const h = harness({
      ...failedChecker("host_verification_request_exhausted"),
      retryActivityRevision: 14,
    });
    await h.check();
    expect(h.ports.command).toHaveBeenCalledWith(run, "accept_plan", 3, 14);
  });

  it("tries a heal again when the run moved as it acted, without spending the ladder", async () => {
    const h = harness(failedChecker("host_verification_request_exhausted"));
    h.ports.command.mockResolvedValueOnce({
      ok: false,
      code: "stale_activity",
      message: "Factory activity changed before Retry.",
    });
    await h.check();
    expect(h.ledger.at(-1)?.line).toContain("Medic will retry Noor on the next check");
    h.set({ ...failedChecker("host_verification_request_exhausted"), activityRevision: 11 });
    await h.check();
    expect(h.ports.command).toHaveBeenLastCalledWith(run, "accept_plan", 3, 11);
    expect(h.asks()).toHaveLength(0);
    expect(h.lastRow()?.line).toBe("Medic retried Noor");
  });

  it("says a heal was refused, never that it was tried, when the Factory would not take it", async () => {
    const h = harness(failedChecker("host_verification_request_exhausted"));
    h.ports.command.mockResolvedValueOnce({
      ok: false,
      code: "review_continuation_unverified",
      message: null,
    });
    await h.check();
    await h.check();
    expect(h.ports.command).toHaveBeenCalledTimes(1);
    expect(h.asks()[0]!.body).toContain(
      "Medic tried: could not retry Noor (refused: review_continuation_unverified)",
    );
  });

  it("goes on up the ladder, to the healer, when a healed failure is back soon", async () => {
    const h = harness(failedChecker("host_verification_request_exhausted"));
    h.ports.providers.mockResolvedValue([HAIKU_READ_ONLY]);
    await h.check();
    expect(h.ports.command).toHaveBeenCalledTimes(1);
    h.set(health({ activityRevision: 11 }));
    await h.check();
    expect(h.ledger.some((entry) => entry.outcome === "healed")).toBe(true);
    // The Checker makes the same mistake again ten minutes later.
    h.advance(10 * MINUTE);
    h.set({ ...failedChecker("host_verification_request_exhausted"), revision: 5 });
    await h.check();
    expect(h.ports.command).toHaveBeenCalledTimes(1);
    expect(h.ports.startHealer).toHaveBeenCalledTimes(1);
  });

  it("leaves a station you pinned on its provider, and remembers it after a restart", async () => {
    const waiting = {
      ...waitingForProvider(["claude/claude-sonnet-5"]),
      failure: {
        stationId: "station_checker",
        role: "checking",
        code: null,
        message: "Provider usage limit reached.",
      },
    };
    const h = harness(waiting);
    h.ports.stationControl.mockResolvedValue({
      ok: false,
      code: "station_pinned_by_you",
      message: "You pinned Noor. Only you can switch it.",
    });
    await h.check();
    h.advance(6 * MINUTE);
    await h.check();
    await h.check();
    expect(h.ports.stationControl).toHaveBeenCalledTimes(1);
    expect(h.ports.command).toHaveBeenCalledWith(run, "accept_plan", 3, 10);
    const refusal = h.ledger.find((entry) => entry.evidence?.code === "station_pinned_by_you");
    expect(refusal?.stationId).toBe("station_checker");

    // A new Medic process reads its ledger and does not try the switch again.
    const again = harness(waiting, undefined, { history: h.ledger });
    await again.check();
    again.advance(6 * MINUTE);
    await again.check();
    expect(again.ports.stationControl).not.toHaveBeenCalledWith(
      run,
      expect.objectContaining({ kind: "switch_provider" }),
    );
    expect(again.ports.command).toHaveBeenCalledWith(run, "accept_plan", 3, 10);
  });

  it("says in words that it left a pinned station alone", async () => {
    const waiting = {
      ...waitingForProvider(["claude/claude-sonnet-5"]),
      failure: {
        stationId: "station_checker",
        role: "checking",
        code: null,
        message: "Provider usage limit reached.",
      },
    };
    const h = harness(waiting);
    h.ports.stationControl.mockResolvedValue({
      ok: false,
      code: "station_pinned_by_you",
      message: null,
    });
    h.ports.command.mockResolvedValue({
      ok: false,
      code: "review_continuation_unverified",
      message: null,
    });
    await exhaustRules(h, () => h.asks().length > 0);
    expect(h.asks()[0]?.body).toContain("left Noor on the provider you pinned");
    expect(h.asks()[0]?.body).not.toContain("station_pinned_by_you");
  });

  it("starts the ladder again for a failure that went away and came back", async () => {
    const h = harness(failedChecker("host_verification_request_exhausted"));
    await h.check();
    h.advance(SETTLE_MS);
    await h.check();
    await h.check();
    expect(h.asks()).toHaveLength(1);
    h.set(health());
    await h.check();
    // Long after: a new failure, not the healed one coming back.
    h.advance(45 * MINUTE);
    h.set({ ...failedChecker("host_verification_request_exhausted"), revision: 9 });
    await h.check();
    expect(h.ports.command).toHaveBeenCalledTimes(2);
    expect(h.ports.command).toHaveBeenLastCalledWith(run, "accept_plan", 9, 10);
  });

  it("asks at once for what only you can do", async () => {
    const h = harness(
      health({
        status: "needs_attention",
        decision: { id: "review_exhausted", optionIds: ["new_run", "stop"] },
      }),
    );
    await h.check();
    expect(h.ports.command).not.toHaveBeenCalled();
    expect(h.notify).toHaveBeenCalledWith(
      expect.objectContaining({ target: "decision", factoryId: "factory_a" }),
    );
  });

  it("restarts a station whose agent is gone by pausing and resuming it", async () => {
    const gone = health();
    gone.stations[1]!.agentActivity = "missing";
    const h = harness(gone);
    let paused = false;
    h.ports.stationControl.mockImplementation(async (_run, command) => {
      if (command.kind === "pause") paused = true;
      return { ok: true, code: null, message: null };
    });
    h.ports.health.mockImplementation(async () => {
      const next = structuredClone(gone);
      if (paused) next.stations[1]!.controlState = "paused";
      return next;
    });
    await h.check();
    h.advance(2 * MINUTE);
    await h.check();
    const kinds = h.ports.stationControl.mock.calls.map(([, command]) => command.kind);
    expect(kinds).toEqual(["pause", "resume"]);
  });

  it("never acts on a station you paused, or a run you left alone", async () => {
    const yours = health({ engineAttached: false });
    yours.stations[1]!.controlState = "paused";
    const h = harness(yours);
    h.advance(10 * MINUTE);
    await h.check();
    expect(h.lastRow()?.state).toBe("paused");
    const alone = harness(health({ engineAttached: false }), {
      enabled: true,
      leaveAlone: ["factory_a"],
      model: "auto",
      healAfterSeconds: 360,
    });
    alone.advance(10 * MINUTE);
    await alone.check();
    expect(alone.lastRow()?.state).toBe("left_alone");
    expect(alone.ports.command).not.toHaveBeenCalled();
  });

  it("leaves a run idle for a day alone", async () => {
    const h = harness(health({ engineAttached: false }));
    h.ports.listRuns.mockResolvedValue([{ ...run, lastActivityAt: "2026-11-07T12:00:00Z" }]);
    h.advance(10 * MINUTE);
    await h.check();
    await h.check();
    expect(h.ports.health).not.toHaveBeenCalled();
    expect(h.ports.command).not.toHaveBeenCalled();
  });

  it("recovers an authorized unlimited run after a day without overriding pause or Stop", async () => {
    const old = { ...run, lastActivityAt: "2026-11-07T12:00:00Z", runUntilComplete: true };
    const h = harness(health({ engineAttached: false }));
    h.ports.listRuns.mockResolvedValue([old]);
    await h.check();
    h.advance(8 * MINUTE);
    await h.check();
    expect(h.ports.command).toHaveBeenCalledWith(old, "resume", 3);

    const pausedHealth = health({ engineAttached: false });
    pausedHealth.stations[1]!.controlState = "paused";
    pausedHealth.stations[1]!.pausedBy = "you";
    const paused = harness(pausedHealth);
    paused.ports.listRuns.mockResolvedValue([old]);
    await paused.check();
    paused.advance(8 * MINUTE);
    await paused.check();
    expect(paused.lastRow()?.state).toBe("paused");
    expect(paused.ports.command).not.toHaveBeenCalled();

    const stopped = harness(health({ engineAttached: false }));
    stopped.ports.listRuns.mockResolvedValue([{ ...old, status: "archived" }]);
    await stopped.check();
    stopped.advance(8 * MINUTE);
    await stopped.check();
    expect(stopped.ports.health).not.toHaveBeenCalled();
    expect(stopped.ports.command).not.toHaveBeenCalled();
  });

  it("answers the Heal button on an old run it otherwise leaves alone", async () => {
    const old = { ...run, lastActivityAt: "2026-11-01T12:00:00Z" };
    const clock = Date.parse("2026-11-09T12:00:00Z");
    const pressed = new Date(clock - MINUTE).toISOString();
    const h = harness(health({ engineAttached: false, healRequestedAt: pressed }));
    h.ports.listRuns.mockResolvedValue([old]);
    const medic = createMedic({
      ports: h.ports,
      notify: vi.fn(),
      now: () => clock,
      pid: 1,
      sleep: async () => {},
      readHealRequest: async () => pressed,
      store: {
        readConfig: async () => ({
          enabled: true,
          leaveAlone: [],
          model: "auto",
          healAfterSeconds: 360,
        }),
        append: async () => {},
        writeState: async () => {},
        writeHeartbeat: async () => {},
      },
    });
    await medic.check();
    expect(h.ports.command).toHaveBeenCalledWith(old, "resume", 3);
  });

  it("heals after your auto heal time, 60 seconds by default, even when a rule waits longer", async () => {
    const h = harness(health({ engineAttached: false }), {
      enabled: true,
      leaveAlone: [],
      model: "auto",
      healAfterSeconds: 60,
    });
    await h.check();
    h.advance(59_000);
    await h.check();
    expect(h.ports.command).not.toHaveBeenCalled();
    h.advance(1_000);
    await h.check();
    expect(h.ports.command).toHaveBeenCalledWith(run, "resume", 3);
  });

  it("with auto heal off, heals only when you press Heal", async () => {
    const h = harness(health({ engineAttached: false }), {
      enabled: true,
      leaveAlone: [],
      model: "auto",
      healAfterSeconds: 0,
    });
    await h.check();
    h.advance(30 * MINUTE);
    await h.check();
    expect(h.ports.command).not.toHaveBeenCalled();
    expect(h.lastRow()?.line).toContain("Auto heal is off");
    h.set(
      health({
        engineAttached: false,
        healRequestedAt: new Date(Date.parse("2026-11-09T12:30:00Z")).toISOString(),
      }),
    );
    await h.check();
    expect(h.ports.command).toHaveBeenCalledWith(run, "resume", 3);
  });

  it("leaves a run alone when it cannot tell when it last worked", async () => {
    const h = harness(health({ engineAttached: false }));
    h.ports.listRuns.mockResolvedValue([{ ...run, lastActivityAt: null }]);
    const medic = createMedic({
      ports: h.ports,
      notify: vi.fn(),
      now: () => Date.parse("2026-11-09T12:00:00Z"),
      pid: 1,
      sleep: async () => {},
      lastWorkedAt: async () => null,
      store: {
        readConfig: async () => ({
          enabled: true,
          leaveAlone: [],
          model: "auto",
          healAfterSeconds: 30,
        }),
        append: async () => {},
        writeState: async () => {},
        writeHeartbeat: async () => {},
      },
    });
    await medic.check();
    expect(h.ports.health).not.toHaveBeenCalled();
  });

  it("does nothing while switched off, and only records a daemon outage", async () => {
    const off = harness(health({ engineAttached: false }), {
      enabled: false,
      leaveAlone: [],
      model: "auto",
    });
    await off.check();
    expect(off.ports.listRuns).not.toHaveBeenCalled();
    const h = harness(health());
    h.ports.daemonAnswers.mockResolvedValue(false);
    await h.check();
    await h.check();
    expect(h.ledger.filter((entry) => entry.kind === "outage")).toHaveLength(1);
    expect(h.ports.listRuns).not.toHaveBeenCalled();
  });

  it("restarts a Factory plugin that stops answering while the host thinks it runs", async () => {
    const h = harness(health());
    h.ports.listRuns.mockResolvedValue(null);
    await h.check();
    expect(h.ports.reloadFactoryPlugin).not.toHaveBeenCalled();
    h.advance(2 * MINUTE);
    await h.check();
    expect(h.ports.reloadFactoryPlugin).toHaveBeenCalledTimes(1);
  });

  it("caps heals per run per hour", async () => {
    // Failures of eight different stations, each healed once: only the hourly cap stops Medic.
    const failing = (index: number) => ({
      ...failedChecker("worker_crashed"),
      failure: {
        stationId: `station_${String(index)}`,
        role: "checking",
        code: "worker_crashed",
        message: "failed",
      },
    });
    const h = harness(failing(0));
    for (let attempt = 0; attempt < 8; attempt += 1) {
      h.set(failing(attempt));
      await h.check();
      // Each Retry clears the decision and the run moves, then another station fails.
      h.set(health({ activityRevision: 20 + attempt }));
      h.advance(MINUTE);
      await h.check();
      h.advance(MINUTE);
    }
    expect(h.ports.command.mock.calls.length).toBe(5);
    expect(h.notify).toHaveBeenCalled();
  });

  it("climbs the ladder for a failure it has no rule for: Retry, then Recover, then asks", async () => {
    const h = harness(
      health({
        status: "needs_attention",
        decision: { id: "brand_new_failure", optionIds: ["retry", "stop"] },
      }),
    );
    await h.check();
    h.advance(MINUTE);
    await h.check();
    expect(h.ports.command).toHaveBeenLastCalledWith(run, "accept_plan", 3, 10);
    h.advance(SETTLE_MS);
    await h.check();
    expect(h.ports.command).toHaveBeenLastCalledWith(run, "recover", 3);
    h.advance(SETTLE_MS);
    await h.check();
    expect(h.asks()).toHaveLength(1);
    expect(h.ledger.filter((entry) => entry.rule === "unknown_retryable").length).toBeGreaterThan(
      0,
    );
  });

  it("recovers a run that says it is working while nothing works or moves", async () => {
    const quiet = health();
    quiet.stations[1]!.status = "queued";
    quiet.stations[1]!.agentActivity = null;
    const h = harness(quiet);
    await h.check();
    h.advance(29 * MINUTE);
    await h.check();
    expect(h.ports.command).not.toHaveBeenCalled();
    h.advance(MINUTE);
    await h.check();
    expect(h.ports.command).toHaveBeenCalledWith(run, "recover", 3);
  });

  it("never answers a decision that is yours, only reminds you", async () => {
    const h = harness(
      health({
        status: "needs_attention",
        decision: { id: "accept_gap", optionIds: ["accept_gap", "stop"] },
      }),
    );
    await h.check();
    h.advance(10 * MINUTE);
    await h.check();
    expect(h.ports.command).not.toHaveBeenCalled();
    expect(h.ports.stationControl).not.toHaveBeenCalled();
    expect(h.asks()).toHaveLength(1);
  });

  it("records how it healed, with the rule, the evidence and how long recovery took", async () => {
    const h = harness(health({ engineAttached: false }));
    await h.check();
    h.advance(7 * MINUTE);
    await h.check();
    h.set(health({ engineAttached: true, activityRevision: 11 }));
    h.advance(MINUTE);
    await h.check();
    const healed = h.ports.record.mock.calls.find(([, entry]) => entry.state === "healed")?.[1];
    expect(healed?.detail).toMatchObject({
      rule: "engine_detached",
      kind: "daemon restarted",
      action: "resume",
      outcome: "healed",
      recoveryMs: MINUTE,
    });
  });

  it("asks the healer when its rules run out, and does what it says", async () => {
    const h = harness(failedChecker("host_verification_request_exhausted"));
    h.ports.providers.mockResolvedValue([
      {
        provider: "claude",
        ready: true,
        defaultModel: "claude-haiku-4-5",
        models: ["claude-haiku-4-5"],
        readOnlyMode: "plan",
      },
    ]);
    h.ports.healerAnswer.mockResolvedValue({
      text: JSON.stringify({
        cause: "The Checker keeps naming a target the page does not have.",
        action: "steer",
        stationId: "station_checker",
        steerText: "Find the greeting by its status role alone.",
        userMessage: "Medic told the Checker how to find the greeting.",
        confidence: "high",
      }),
      problem: null,
    });
    await h.check();
    h.advance(SETTLE_MS);
    await h.check();
    expect(h.ports.startHealer).toHaveBeenCalledWith(
      run,
      expect.objectContaining({ provider: "claude", model: "claude-haiku-4-5", modeId: "plan" }),
    );
    expect(h.lastRow()?.line).toBe("The healer is looking at this run.");
    await new Promise((done) => setTimeout(done, 0));
    await h.check();
    expect(h.ports.stationControl).toHaveBeenCalledWith(
      run,
      expect.objectContaining({
        kind: "steer",
        text: "Find the greeting by its status role alone.",
      }),
    );
    const action = h.notify.mock.calls
      .map(([ask]) => ask)
      .find((ask) => ask.kind === "action" && ask.agentId);
    expect(action).toMatchObject({
      agentId: "agent_healer",
      body: "Medic told the Checker how to find the greeting.",
    });
  });

  it("asks the healer, not for a sign-in, when a run waits on its provider while others are ready", async () => {
    const h = harness(waitingForProvider(["claude/claude-haiku-4-5", "pi/zai/glm-5.3-flash"]));
    h.ports.providers.mockResolvedValue([HAIKU_READ_ONLY]);
    h.ports.healerAnswer.mockResolvedValue({
      text: JSON.stringify({
        cause: "Every station is accepted; the run's engine detached before it finished.",
        action: "recover",
        userMessage: "Medic recovered the run so it can finish.",
      }),
      problem: null,
    });
    await exhaustRules(h, () => commandKinds(h).includes("recover"));
    expect(h.ports.startHealer).toHaveBeenCalledTimes(1);
    expect(h.ports.command).toHaveBeenCalledWith(run, "recover", expect.anything());
    expect(h.asks()).toHaveLength(0);
  });

  it("asks you to sign in, without the healer, when no provider is ready", async () => {
    const h = harness(waitingForProvider([]));
    h.ports.providers.mockResolvedValue([HAIKU_READ_ONLY]);
    await exhaustRules(h);
    expect(h.ports.startHealer).not.toHaveBeenCalled();
    expect(h.asks()).toHaveLength(1);
  });

  it("holds back a healer that wants to restart a station that has not started", async () => {
    const queued = failedChecker("host_verification_request_exhausted");
    queued.stations[1]!.status = "queued";
    const h = harness(queued);
    h.ports.providers.mockResolvedValue([
      {
        provider: "claude",
        ready: true,
        defaultModel: "claude-haiku-4-5",
        models: [],
        readOnlyMode: "plan",
      },
    ]);
    h.ports.healerAnswer.mockResolvedValue({
      text: '{"action":"restart_station","stationId":"station_checker"}',
      problem: null,
    });
    await h.check();
    h.advance(SETTLE_MS);
    await h.check();
    await new Promise((done) => setTimeout(done, 0));
    await h.check();
    expect(h.ports.stationControl).not.toHaveBeenCalled();
    expect(h.ledger.some((entry) => entry.line.includes("held back"))).toBe(true);
  });

  it("reads a terse verdict, and a healthy run's none, without asking you", async () => {
    const h = harness(health({ healRequestedAt: "2026-11-09T12:00:00.000Z" }));
    h.ports.providers.mockResolvedValue([
      {
        provider: "claude",
        ready: true,
        defaultModel: "claude-haiku-4-5",
        models: [],
        readOnlyMode: "plan",
      },
    ]);
    h.ports.healerAnswer.mockResolvedValue({
      text: '```json\n{"action":"none","reason":"Lisa is working."}\n```',
      problem: null,
    });
    await h.check();
    await new Promise((done) => setTimeout(done, 0));
    await h.check();
    expect(h.asks()).toHaveLength(0);
    expect(h.lastRow()?.line).toBe("The healer found nothing to fix: Lisa is working.");
  });

  it("turns a healer that says only you can help into an ask with its words", async () => {
    const h = harness(failedChecker("host_verification_request_exhausted"));
    h.ports.providers.mockResolvedValue([
      {
        provider: "factory-goose",
        ready: true,
        defaultModel: "glm",
        models: ["glm"],
        readOnlyMode: "chat",
      },
    ]);
    h.ports.healerAnswer.mockResolvedValue({
      text: '{"cause":"The project has no package.json.","action":"ask","stationId":null,"steerText":null,"userMessage":"Add a package.json, then press Heal.","confidence":"medium"}',
      problem: null,
    });
    await h.check();
    h.advance(SETTLE_MS);
    await h.check();
    await new Promise((done) => setTimeout(done, 0));
    await h.check();
    expect(h.asks().at(-1)).toMatchObject({
      body: "Add a package.json, then press Heal.",
      agentId: "agent_healer",
    });
    await h.check();
    expect(h.ports.startHealer).toHaveBeenCalledTimes(1);
  });

  it("asks you about a pending permission after two minutes, in its own words, with no healer", async () => {
    const waiting = health();
    const [maker, checker] = waiting.stations;
    const h = harness({
      ...waiting,
      stations: [maker!, { ...checker!, agentActivity: "permission" }],
    });
    h.ports.providers.mockResolvedValue([HAIKU_READ_ONLY]);
    await h.check();
    expect(h.asks()).toHaveLength(0);
    h.advance(2 * MINUTE);
    await h.check();
    expect(h.ports.startHealer).not.toHaveBeenCalled();
    expect(h.asks()).toHaveLength(1);
    expect(h.asks()[0]!.body).toContain("Open the station and answer its permission request.");
  });

  it("writes no diagnosis for a stall that clears inside its wait", async () => {
    const stalled = health();
    const [maker, checker] = stalled.stations;
    const h = harness({
      ...stalled,
      stations: [maker!, { ...checker!, agentActivity: "idle" }],
    });
    await h.check();
    expect(h.lastRow()?.line).toContain("Watching");
    h.advance(30_000);
    h.set(health());
    await h.check();
    expect(h.ledger.filter((entry) => entry.kind === "diagnosis")).toEqual([]);
    // One that lasts is written down when Medic acts on it.
    h.set({ ...stalled, stations: [maker!, { ...checker!, agentActivity: "idle" }] });
    await h.check();
    h.advance(6 * MINUTE);
    await h.check();
    expect(h.ledger.filter((entry) => entry.kind === "diagnosis")).toHaveLength(1);
    expect(h.ledger.some((entry) => entry.kind === "heal")).toBe(true);
  });

  it("never sends a decision that is yours to the healer", async () => {
    const h = harness(
      health({
        status: "needs_attention",
        decision: { id: "review_exhausted", optionIds: ["new_run", "stop"] },
      }),
    );
    h.ports.providers.mockResolvedValue([
      {
        provider: "claude",
        ready: true,
        defaultModel: "claude-haiku-4-5",
        models: [],
        readOnlyMode: "plan",
      },
    ]);
    await h.check();
    expect(h.ports.startHealer).not.toHaveBeenCalled();
    expect(h.asks()).toHaveLength(1);
  });

  it("restarts a station it paused itself, never one you paused", async () => {
    const medicPaused = health();
    medicPaused.stations[1]!.controlState = "paused";
    medicPaused.stations[1]!.pausedBy = "medic";
    const h = harness(medicPaused);
    await h.check();
    h.advance(MINUTE);
    await h.check();
    expect(h.ports.stationControl).toHaveBeenCalledWith(
      run,
      expect.objectContaining({ kind: "resume" }),
    );
    const yours = health();
    yours.stations[1]!.controlState = "paused";
    yours.stations[1]!.pausedBy = "you";
    const mine = harness(yours);
    mine.advance(10 * MINUTE);
    await mine.check();
    expect(mine.ports.stationControl).not.toHaveBeenCalled();
    expect(mine.lastRow()?.state).toBe("paused");
  });

  it("asks before freeing disk space, and recommends one run at a time when memory is short", async () => {
    const h = harness(health());
    const notify = vi.fn();
    const medic = createMedic({
      ports: h.ports,
      notify,
      now: () => Date.parse("2026-11-09T12:00:00Z"),
      pid: 1,
      sleep: async () => {},
      machine: async () => ({
        diskFreeBytes: 2 * 1024 ** 3,
        diskTotalBytes: 500 * 1024 ** 3,
        memoryFreePercent: 6,
      }),
      store: {
        readConfig: async () => ({
          enabled: true,
          leaveAlone: [],
          model: "auto",
          healAfterSeconds: 360,
        }),
        append: async () => {},
        writeState: async () => {},
        writeHeartbeat: async () => {},
      },
    });
    h.ports.listRuns.mockResolvedValue([run, { ...run, factoryId: "factory_b", name: "dice" }]);
    await medic.check();
    const titles = notify.mock.calls.map(([ask]) => ask.title);
    expect(titles).toContain("Disk nearly full");
    expect(titles).toContain("Memory is short");
    const disk = notify.mock.calls.find(([ask]) => ask.title === "Disk nearly full")![0];
    expect(disk.body).toContain("removing 2 finished Factory runs");
    expect(h.ports.command).not.toHaveBeenCalled();
  });

  it("gives up on a heal the run never moves after", async () => {
    const h = harness(health({ engineAttached: false }));
    await h.check();
    h.advance(7 * MINUTE);
    await h.check();
    h.set(health({ engineAttached: true }));
    h.advance(PROGRESS_WINDOW_MS);
    await h.check();
    expect(h.ledger.some((entry) => entry.outcome === "no_progress")).toBe(true);
  });
});

const CLAUDE_DIRECT: DirectProviderFacts = {
  provider: "claude",
  label: "Claude",
  enabled: true,
  installed: true,
  auth: "authenticated",
  models: [{ id: "claude-haiku-4-5", isDefault: true }],
  modes: [
    { id: "default", label: "Always ask" },
    { id: "plan", label: "Plan" },
  ],
  error: null,
};

/** A provider whose every mode can change files: the healer never runs on it. */
const WRITES_ONLY: DirectProviderFacts = {
  provider: "acme",
  label: "Acme",
  enabled: true,
  installed: true,
  auth: null,
  models: [{ id: "acme-small", isDefault: true }],
  modes: [{ id: "full-access", label: "Full access" }],
  error: null,
};

const RECOVER_VERDICT = {
  cause: "The daemon stopped while the Checker was working.",
  action: "recover",
  stationId: null,
  steerText: null,
  userMessage: "The run lost its daemon mid-check.",
  confidence: "high",
};

function directPorts(verdict: object = RECOVER_VERDICT) {
  return {
    survey: vi.fn(async () => [WRITES_ONLY, CLAUDE_DIRECT]),
    startHealer: vi.fn(async () => "direct:1"),
    healerAnswer: vi.fn(async () => ({ text: JSON.stringify(verdict), problem: null })),
    releaseHealer: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  } satisfies DirectPorts;
}

const flush = () => new Promise((done) => setTimeout(done, 0));

/** Watches the run once, then loses the daemon and checks until the direct healer answered. */
async function outage(h: ReturnType<typeof harness>) {
  await h.check();
  h.ports.daemonAnswers.mockResolvedValue(false);
  h.advance(MINUTE);
  await h.check();
  h.advance(2 * MINUTE);
  await h.check();
  await flush();
  h.advance(30_000);
  await h.check();
}

describe("medic reasoning with the run's own models", () => {
  const OPUS_FIRST = [
    {
      provider: "claude",
      ready: true,
      defaultModel: "claude-opus-5",
      models: ["claude-opus-5", "claude-haiku-4-5"],
      readOnlyMode: "plan",
    },
    { provider: "pi", ready: true, defaultModel: "minimax/MiniMax-M3", models: [] },
  ];

  it("takes a model the run works with before the host's first provider", () => {
    expect(
      resolveHealerModel("auto", OPUS_FIRST, ["pi/minimax/MiniMax-M3", "claude/claude-haiku-4-5"]),
    ).toEqual({ provider: "claude", model: "claude-haiku-4-5", modeId: "plan" });
  });

  it("falls back to the first ready provider's smallest model when no model of the run can only read", () => {
    expect(resolveHealerModel("auto", OPUS_FIRST, ["pi/minimax/MiniMax-M3"])).toEqual({
      provider: "claude",
      model: "claude-haiku-4-5",
      modeId: "plan",
    });
    expect(resolveHealerModel("auto", OPUS_FIRST, ["claude/claude-retired-1"])).toMatchObject({
      model: "claude-haiku-4-5",
    });
    // With no model it can tell is small, the provider's default stays.
    const unnamed = [{ ...OPUS_FIRST[0]!, defaultModel: "big-1", models: ["big-1", "big-2"] }];
    expect(resolveHealerModel("auto", unnamed, [])).toMatchObject({ model: "big-1" });
  });

  it("never reasons through the provider the run is stuck on while another can", () => {
    const pool = [
      ...OPUS_FIRST,
      { ...OPUS_FIRST[0]!, provider: "goose", defaultModel: "glm", models: ["glm"] },
    ];
    expect(resolveHealerModel("auto", pool, ["claude/claude-haiku-4-5"], "claude")).toEqual({
      provider: "goose",
      model: "glm",
      modeId: "plan",
    });
    expect(resolveHealerModel("claude/claude-haiku-4-5", pool, [], "claude")).toMatchObject({
      provider: "goose",
    });
    // With nothing else to reason with, the stuck provider is still better than no healer.
    expect(
      resolveHealerModel("auto", OPUS_FIRST, ["claude/claude-haiku-4-5"], "claude"),
    ).toMatchObject({ provider: "claude", model: "claude-haiku-4-5" });
  });

  it("starts the healer away from a provider that is out of quota", async () => {
    const waiting = waitingForProvider(["codex/gpt-6-luna"]);
    const [maker, checker] = waiting.stations;
    const h = harness({
      ...waiting,
      failure: { stationId: "station_checker", role: "checking", code: null, message: "quota" },
      stations: [maker!, { ...checker!, status: "failed", provider: "claude/claude-haiku-4-5" }],
    });
    h.ports.providers.mockResolvedValue([
      ...OPUS_FIRST,
      { ...OPUS_FIRST[0]!, provider: "goose", defaultModel: "glm", models: ["glm"] },
    ]);
    await exhaustRules(h, () => h.ports.startHealer.mock.calls.length > 0);
    expect(h.ports.startHealer).toHaveBeenCalledWith(
      run,
      expect.objectContaining({ provider: "goose", model: "glm" }),
    );
  });

  it("keeps your chosen model over the run's", () => {
    expect(
      resolveHealerModel("claude/claude-sonnet-5", OPUS_FIRST, ["claude/claude-haiku-4-5"]),
    ).toMatchObject({ model: "claude-sonnet-5" });
  });

  it("starts the healer on the run's model, the troubled station's provider last", async () => {
    const stuck = failedChecker("host_verification_request_exhausted");
    const [maker, checker] = stuck.stations;
    const h = harness({
      ...stuck,
      stations: [maker!, { ...checker!, provider: "claude/claude-haiku-4-5" }],
    });
    h.ports.providers.mockResolvedValue(OPUS_FIRST);
    await h.check();
    h.advance(SETTLE_MS);
    await h.check();
    expect(h.ports.startHealer).toHaveBeenCalledWith(
      run,
      expect.objectContaining({ provider: "claude", model: "claude-haiku-4-5" }),
    );
  });
});

describe("direct providers", () => {
  it("runs the healer only on a ready provider with a mode that cannot change files", () => {
    const signedOut = { ...CLAUDE_DIRECT, auth: "unauthenticated" as const };
    const missing = { ...CLAUDE_DIRECT, installed: false };
    expect(resolveHealerModel("auto", directReadiness([WRITES_ONLY, CLAUDE_DIRECT]))).toEqual({
      provider: "claude",
      model: "claude-haiku-4-5",
      modeId: "plan",
    });
    expect(resolveHealerModel("auto", directReadiness([WRITES_ONLY]))).toBeNull();
    expect(resolveHealerModel("auto", directReadiness([signedOut]))).toBeNull();
    expect(resolveHealerModel("auto", directReadiness([missing]))).toBeNull();
  });

  it("says, in the host's order, which providers Medic reaches without the daemon", () => {
    const off = { ...CLAUDE_DIRECT, provider: "codex", label: "Codex", enabled: false };
    expect(directReach([WRITES_ONLY, CLAUDE_DIRECT, off])).toEqual([
      {
        provider: "acme",
        label: "Acme",
        installed: true,
        signedIn: null,
        readOnlyMode: null,
        readOnlyModeLabel: null,
        problem: null,
        ready: false,
      },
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
    ]);
  });
});

describe("medic with the daemon down", () => {
  it("diagnoses through the provider's own CLI, asks you, and heals once the daemon answers", async () => {
    const direct = directPorts();
    const daemonLog = vi.fn(async () => ["Worker exited (code 1)"]);
    const detached = health({ engineAttached: false });
    const h = harness(detached, undefined, { direct, daemonLog });
    await outage(h);

    expect(direct.startHealer).toHaveBeenCalledWith(
      run,
      expect.objectContaining({ provider: "claude", model: "claude-haiku-4-5", modeId: "plan" }),
    );
    const prompt = direct.startHealer.mock.calls[0]![1].prompt;
    expect(prompt).toContain("The openKals daemon is not answering");
    expect(prompt).toContain("Worker exited (code 1)");
    expect(direct.releaseHealer).toHaveBeenCalledWith("direct:1");
    expect(h.ports.startHealer).not.toHaveBeenCalled();
    expect(h.ports.command).not.toHaveBeenCalled();
    expect(h.ledger).toContainEqual(
      expect.objectContaining({
        kind: "heal",
        action: "recover",
        outcome: "skipped",
        line: "The healer found: The daemon stopped while the Checker was working. The daemon is down, so Medic will run the Factory's Recover once it answers.",
      }),
    );
    const [asked] = h.asks();
    expect(asked).toMatchObject({ title: "greeting waits for the daemon", target: "run" });
    expect(asked).not.toHaveProperty("agentId");
    const state = h.states.at(-1)!;
    expect(state.medic.daemon).toBe("down");
    expect(state.medic.direct?.map((entry) => [entry.provider, entry.ready])).toEqual([
      ["acme", false],
      ["claude", true],
    ]);
    expect(h.lastRow()).toMatchObject({
      state: "healing",
      line: "The daemon is down. Medic will run the Factory's Recover once it answers.",
    });

    h.ports.daemonAnswers.mockResolvedValue(true);
    h.advance(MINUTE);
    await h.check();
    expect(h.ports.command).toHaveBeenCalledWith(run, "recover", 3);
  });

  it("drops a heal chosen during the outage when nothing is wrong once the daemon is back", async () => {
    const h = harness(health(), undefined, { direct: directPorts() });
    await outage(h);
    h.ports.daemonAnswers.mockResolvedValue(true);
    h.advance(MINUTE);
    await h.check();
    expect(h.ports.command).not.toHaveBeenCalled();
    expect(h.ledger.some((entry) => /Nothing is wrong with the run now/.test(entry.line))).toBe(
      true,
    );
  });

  it("drops a heal chosen during the outage when the run moved once the daemon came back", async () => {
    const h = harness(health(), undefined, { direct: directPorts() });
    await outage(h);
    h.ports.daemonAnswers.mockResolvedValue(true);
    h.set(health({ activityRevision: 12 }));
    h.advance(MINUTE);
    await h.check();
    expect(h.ports.command).not.toHaveBeenCalled();
    expect(h.ledger.some((entry) => /dropped the healer's recover/.test(entry.line))).toBe(true);
  });

  it("asks you once when the daemon stays down and no provider can run the healer without it", async () => {
    const direct = directPorts();
    direct.survey.mockResolvedValue([WRITES_ONLY]);
    const notify = harness(health(), undefined, { direct });
    await outage(notify);
    notify.advance(10 * MINUTE);
    await notify.check();
    await notify.check();
    expect(direct.startHealer).not.toHaveBeenCalled();
    const outageAsks = notify.notify.mock.calls
      .map(([ask]) => ask)
      .filter((ask) => ask.title === "openKals daemon is down");
    expect(outageAsks).toHaveLength(1);
    expect(outageAsks[0]!.body).toContain("no provider Medic can reach without it");
  });
});

describe("medic and a cut-off turn", () => {
  it("resumes a station whose turn was cut off, and leaves one you paused alone", async () => {
    const cut = health();
    cut.stations[1] = {
      ...cut.stations[1]!,
      status: "waiting",
      agentActivity: "closed",
      controlState: "paused",
      pausedBy: "interrupted",
    };
    const h = harness(cut, { enabled: true, leaveAlone: [], model: "auto", healAfterSeconds: 60 });
    await h.check();
    h.advance(2 * MINUTE);
    await h.check();
    expect(h.ports.stationControl).toHaveBeenCalledWith(
      run,
      expect.objectContaining({ kind: "resume", stationId: "station_checker" }),
    );

    const yours = health();
    yours.stations[1] = { ...cut.stations[1]!, pausedBy: "you" };
    const mine = harness(yours, {
      enabled: true,
      leaveAlone: [],
      model: "auto",
      healAfterSeconds: 60,
    });
    await mine.check();
    mine.advance(10 * MINUTE);
    await mine.check();
    expect(mine.ports.stationControl).not.toHaveBeenCalled();
    expect(mine.lastRow()?.state).toBe("paused");
  });
});

describe("medic choosing its model", () => {
  it("waits for providers the daemon is still asking before saying none can run the healer", async () => {
    const h = harness(health());
    h.ports.providers.mockResolvedValue([
      { ...HAIKU_READ_ONLY, ready: false, models: [], defaultModel: null, loading: true },
    ]);
    await h.check();
    expect(h.notify).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: "Factory Medic needs a model" }),
    );
    h.ports.providers.mockResolvedValue([HAIKU_READ_ONLY]);
    h.advance(30_000);
    await h.check();
    expect(h.states.at(-1)?.medic.modelInUse).toBe("claude/claude-haiku-4-5");
  });
});

describe("medic after a healer heal that did not help", () => {
  it("keeps the healer's finding in the ask", async () => {
    const h = harness(waitingForProvider(["claude/claude-haiku-4-5", "pi/zai/glm-5.3-flash"]));
    h.ports.providers.mockResolvedValue([HAIKU_READ_ONLY]);
    h.ports.healerAnswer.mockResolvedValue({
      text: JSON.stringify({
        cause: "Discovery waits for a provider that is not signed in.",
        action: "recover",
        userMessage: "Sign in to the provider discovery is pinned to, or pick another.",
      }),
      problem: null,
    });
    await exhaustRules(h, () => h.asks().length > 0);
    await exhaustRules(h, () => h.asks().length > 0);
    expect(commandKinds(h)).toContain("recover");
    const [asked] = h.asks();
    expect(asked?.body).toBe(
      "The healer found: Discovery waits for a provider that is not signed in. Medic ran the Factory's Recover; it did not help. Sign in to the provider discovery is pinned to, or pick another.",
    );
    expect(asked?.agentId).toBe("agent_healer");
  });

  it("forgets the finding once the run is well, so a later problem gets its own words", async () => {
    const h = harness(waitingForProvider(["claude/claude-haiku-4-5", "pi/zai/glm-5.3-flash"]));
    h.ports.providers.mockResolvedValue([HAIKU_READ_ONLY]);
    h.ports.healerAnswer.mockResolvedValue({
      text: JSON.stringify({
        cause: "Discovery waits for a provider that is not signed in.",
        action: "recover",
        userMessage: "Sign in to the provider discovery is pinned to.",
      }),
      problem: null,
    });
    await exhaustRules(h, () => h.asks().length > 0);
    await exhaustRules(h, () => h.asks().length > 0);
    const before = h.asks().length;
    expect(h.asks()[0]?.body).toContain("Discovery waits");
    h.set(health({ activityRevision: 20 }));
    h.advance(MINUTE);
    await h.check();
    h.ports.healerAnswer.mockResolvedValue({
      text: JSON.stringify({
        cause: "The Checker's worker crashed twice.",
        action: "ask",
        userMessage: "Open the Checker's chat to see why it crashes.",
      }),
      problem: null,
    });
    h.set(failedChecker("worker_crashed"));
    await exhaustRules(h, () => h.asks().length > before);
    await exhaustRules(h, () => h.asks().length > before);
    const later = h.asks().slice(before);
    expect(later.length).toBeGreaterThan(0);
    for (const asked of later) expect(asked.body).not.toContain("Discovery waits");
  });
});
