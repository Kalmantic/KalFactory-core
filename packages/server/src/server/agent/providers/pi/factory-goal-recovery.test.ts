import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, test, vi } from "vitest";
import { piFactoryGoalExtensionSource } from "./factory-goal.js";
import { piFactoryRecoveryObservation } from "./recovery-goal.js";
import type { PiFactorySessionGoal } from "./options.js";
import type { FactorySessionGoalState } from "../../agent-sdk-types.js";

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const objective = "Repair the existing counter and retain its goal";
const goal: PiFactorySessionGoal = {
  version: 1,
  scope: "station",
  factoryId: "factory-1",
  stationId: "writer",
  generation: 2,
  goalId: "goal-1",
  objective,
  objectiveDigest: createHash("sha256").update(objective).digest("hex"),
};
interface Entry {
  type: string;
  timestamp: string;
  [key: string]: unknown;
}
interface Context {
  sessionManager: { getBranch(): Entry[]; getSessionId(): string };
  ui: { notify(text: string): void };
}
type Listener = (event: { systemPrompt: string }, context: Context) => Promise<unknown>;

async function fixture(retained?: Entry[]) {
  const root = await mkdtemp(path.join(tmpdir(), "openkals-pi-recovery-goal-"));
  roots.push(root);
  const file = path.join(root, "goal.mjs"),
    secret = Buffer.alloc(32, 6).toString("base64url");
  await writeFile(file, piFactoryGoalExtensionSource(goal, secret));
  const entries = retained ?? [],
    notices: string[] = [],
    listeners = new Map<string, Listener>();
  let command: ((text: string, context: Context) => Promise<void>) | undefined;
  const context: Context = {
    sessionManager: { getBranch: () => entries, getSessionId: () => "session-1" },
    ui: { notify: (text) => notices.push(text) },
  };
  const module = await import(pathToFileURL(file).href);
  module.default({
    registerCommand(_name: string, spec: { handler: NonNullable<typeof command> }) {
      command = spec.handler;
    },
    registerTool() {},
    appendEntry(customType: string, data: unknown) {
      entries.push({
        type: "custom",
        timestamp: new Date(Date.now()).toISOString(),
        customType,
        data,
      });
    },
    on(name: string, listener: Listener) {
      listeners.set(name, listener);
    },
  });
  return {
    entries,
    async event(name: string) {
      const listener = listeners.get(name);
      expect(listener).toBeTypeOf("function");
      return listener!({ systemPrompt: "TRUSTED" }, context);
    },
    async control(action: string, transition?: unknown) {
      const requestId = `request-${notices.length}`;
      await command!(
        Buffer.from(
          JSON.stringify({ requestId, secret, action, allowCreate: true, transition }),
        ).toString("base64url"),
        context,
      );
      const notice = notices.at(-1)!;
      expect(notice.startsWith("OPENKALS_COMMAND_RESULT ")).toBe(true);
      return JSON.parse(notice.slice("OPENKALS_COMMAND_RESULT ".length));
    },
    assistant(totalTokens = 30) {
      entries.push({
        type: "message",
        timestamp: new Date(Date.now()).toISOString(),
        message: {
          role: "assistant",
          usage: { input: 10, output: 10, cacheRead: 5, cacheWrite: 5, totalTokens },
        },
      });
    },
  };
}

test("managed recovery reads an explicit zero baseline without starting a turn", async () => {
  vi.spyOn(Date, "now").mockReturnValue(1_000_000);
  const f = await fixture();
  expect((await f.control("bootstrap")).ok).toBe(true);
  const read = await f.control("recovery");
  expect(read.ok).toBe(true);
  expect(read.result.recovery).toEqual({
    kind: "recorded",
    version: 1,
    createdAtMs: 1_000_000,
    updatedAtMs: 1_000_000,
    tokensUsed: 0,
    runtimeMs: 0,
  });
  expect(f.entries).toHaveLength(1);
});

test("usage and settled runtime survive a new extension instance, pause and another turn", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
  const f = await fixture();
  await f.control("bootstrap");
  await f.event("before_agent_start");
  expect((await f.control("recovery")).result.recovery).toEqual({ kind: "not_recorded" });
  f.assistant();
  clock.mockReturnValue(1_001_250);
  await f.event("agent_end");
  const first = (await f.control("recovery")).result;
  expect(first.recovery).toEqual({
    kind: "recorded",
    version: 1,
    createdAtMs: 1_000_000,
    updatedAtMs: 1_001_250,
    tokensUsed: 30,
    runtimeMs: 1250,
  });
  const cold = await fixture(f.entries);
  expect((await cold.control("recovery")).result).toEqual(first);
  await cold.control("transition", {
    goalId: goal.goalId,
    generation: 2,
    expectedRevision: 0,
    commandId: "pause",
    status: "paused",
  });
  expect((await cold.control("recovery")).result.state.status).toBe("paused");
  await cold.control("transition", {
    goalId: goal.goalId,
    generation: 2,
    expectedRevision: 1,
    commandId: "resume",
    status: "active",
  });
  clock.mockReturnValue(1_002_000);
  await cold.event("before_agent_start");
  cold.assistant();
  clock.mockReturnValue(1_004_500);
  await cold.event("agent_end");
  const read = (await cold.control("recovery")).result;
  expect(read.recovery.tokensUsed).toBe(60);
  expect(read.recovery.runtimeMs).toBe(3750);
  expect(piFactoryRecoveryObservation(goal, read.state, read.recovery, "r1")).toEqual({
    kind: "recorded",
    revision: "r1",
    goal: {
      sessionId: "session-1",
      objective,
      status: "active",
      tokenBudget: null,
      tokensUsed: 60,
      timeUsedSeconds: 3,
      createdAt: 1000,
      updatedAt: 1004,
    },
  });
});

test("an older branch with unmeasured work never gains an invented zero allowance or usage", async () => {
  const f = await fixture();
  await f.control("bootstrap");
  f.assistant();
  expect((await f.control("recovery")).result.recovery).toEqual({ kind: "not_recorded" });
});

test.each(["user", "toolResult"])(
  "older %s work without an assistant response does not imply zero usage",
  async (role) => {
    const f = await fixture();
    await f.control("bootstrap");
    f.entries.push({
      type: "message",
      timestamp: new Date(Date.now()).toISOString(),
      message: { role, content: "Retained work without measured runtime or token evidence" },
    });
    expect((await f.control("recovery")).result.recovery).toEqual({ kind: "not_recorded" });
  },
);

test("a settled turn without native usage cannot manufacture a zero token count", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
  const f = await fixture();
  await f.control("bootstrap");
  await f.event("before_agent_start");
  clock.mockReturnValue(1_001_000);
  await f.event("agent_end");
  expect((await f.control("recovery")).result.recovery).toEqual({ kind: "not_recorded" });
});

test.each(["stop", "error", "aborted"])(
  "Pi's default zero usage on %s is not evidence of a zero-token call",
  async (stopReason) => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const f = await fixture();
    await f.control("bootstrap");
    await f.event("before_agent_start");
    f.entries.push({
      type: "message",
      timestamp: new Date(Date.now()).toISOString(),
      message: {
        role: "assistant",
        stopReason,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
      },
    });
    clock.mockReturnValue(1_001_000);
    await f.event("agent_end");
    expect((await f.control("recovery")).result.recovery).toEqual({ kind: "not_recorded" });
  },
);

test("native entry timestamps may follow the start measurement without losing the span", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
  const f = await fixture();
  await f.control("bootstrap");
  await f.event("before_agent_start");
  f.entries.at(-1)!.timestamp = new Date(1_000_002).toISOString();
  clock.mockReturnValue(1_000_003);
  f.assistant();
  clock.mockReturnValue(1_002_000);
  await f.event("agent_end");
  expect((await f.control("recovery")).result.recovery).toMatchObject({
    kind: "recorded",
    tokensUsed: 30,
    runtimeMs: 2000,
  });
});

test("separate native usage entries count within measured work and stay unknown outside it", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
  const f = await fixture();
  await f.control("bootstrap");
  await f.event("before_agent_start");
  f.assistant();
  const usage = { input: 2, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 3 };
  f.entries.push({
    type: "usage",
    timestamp: new Date(Date.now()).toISOString(),
    kind: "cache_warm",
    usage,
  });
  clock.mockReturnValue(1_001_000);
  await f.event("agent_end");
  expect((await f.control("recovery")).result.recovery).toMatchObject({
    kind: "recorded",
    tokensUsed: 33,
  });
  f.entries.push({
    type: "usage",
    timestamp: new Date(Date.now()).toISOString(),
    kind: "cache_warm",
    usage,
  });
  expect((await f.control("recovery")).result.recovery).toEqual({ kind: "not_recorded" });
});

test.each([
  "missing-usage",
  "bad-tokens",
  "unfinished-turn",
  "duplicate-start",
  "clock-reversed",
  "compaction",
])("%s keeps recovery evidence missing", async (kind) => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
  const f = await fixture();
  await f.control("bootstrap");
  await f.event("before_agent_start");
  f.assistant();
  clock.mockReturnValue(1_001_000);
  await f.event("agent_end");
  if (kind === "missing-usage")
    (f.entries.find((e) => e.type === "message")!.message as Record<string, unknown>).usage =
      undefined;
  if (kind === "bad-tokens") f.assistant(-1);
  if (kind === "unfinished-turn") await f.event("before_agent_start");
  if (kind === "duplicate-start") {
    await f.event("before_agent_start");
    await f.event("before_agent_start");
    await f.event("agent_end");
  }
  if (kind === "clock-reversed") {
    await f.event("before_agent_start");
    clock.mockReturnValue(1_000_500);
    await f.event("agent_end");
  }
  if (kind === "compaction")
    f.entries.push({ type: "compaction", timestamp: new Date(Date.now()).toISOString() });
  expect((await f.control("recovery")).result.recovery).toEqual({ kind: "not_recorded" });
});

test("a host refuses missing, inconsistent or overflowing native evidence", () => {
  const state: FactorySessionGoalState = {
    version: 1,
    goalId: goal.goalId,
    generation: 2,
    objectiveDigest: goal.objectiveDigest,
    sessionId: "session-1",
    status: "active",
    revision: 0,
    visibility: "branch-visible",
  };
  const evidence = {
    kind: "recorded",
    version: 1,
    createdAtMs: 1000,
    updatedAtMs: 2000,
    tokensUsed: 30,
    runtimeMs: 1000,
  };
  for (const invalid of [
    undefined,
    { kind: "not_recorded" },
    { ...evidence, tokensUsed: NaN },
    { ...evidence, tokensUsed: Number.MAX_SAFE_INTEGER + 1 },
    { ...evidence, updatedAtMs: 500 },
    { ...evidence, runtimeMs: 2000 },
  ])
    expect(piFactoryRecoveryObservation(goal, state, invalid, "r1")).toMatchObject({
      kind: "not_recorded",
      revision: "r1",
    });
  expect(
    piFactoryRecoveryObservation(goal, { ...state, goalId: "other" }, evidence, "r1"),
  ).toMatchObject({ kind: "not_recorded", evidence: { state: "unknown" } });
});
