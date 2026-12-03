import { expect, test, vi } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { CodexAppServerAgentSession } from "./codex-app-server-agent.js";
import { createFakeCodexAppServer } from "./codex/test-utils/fake-app-server.js";

const originalGoal = {
  threadId: "thread-1",
  objective: "Finish the approved goal",
  status: "active",
  tokenBudget: 1000,
  tokensUsed: 700,
  timeUsedSeconds: 40,
  createdAt: 1000,
  updatedAt: 1100,
};

function goalFixture(options: { refusePause?: boolean; runningTurn?: boolean } = {}) {
  let goal = { ...originalGoal };
  let running = options.runningTurn ?? false;
  const app = createFakeCodexAppServer({
    "thread/goal/get": () => ({ goal }),
    "thread/goal/set": (params) => {
      if (options.refusePause)
        return { __jsonRpcError: { code: -32000, message: "Native pause refused" } };
      const input = params as { status: string };
      goal = { ...goal, status: input.status };
      return { goal };
    },
    "thread/read": () => ({
      thread: {
        id: "thread-1",
        status: { type: running ? "active" : "idle" },
        turns: running ? [{ id: "queued-goal-turn", status: "inProgress" }] : [],
      },
    }),
    "turn/interrupt": () => {
      running = false;
      return {};
    },
  });
  const spawn = vi.fn(async () => app.child);
  const session = new CodexAppServerAgentSession(
    { provider: "codex", cwd: process.cwd(), model: "gpt-6-luna" },
    { sessionId: "thread-1" },
    createTestLogger(),
    spawn,
    {},
    false,
    true,
  );
  return { session, app, spawn, goal: () => goal };
}

test("Stop pauses the saved native goal without replenishing its budget", async () => {
  const f = goalFixture();
  await f.session.connect();
  await f.session.close();
  expect(f.goal()).toEqual({ ...originalGoal, status: "paused" });
  expect(await f.session.inspectRecoveryGoal()).toMatchObject({
    kind: "recorded",
    goal: { status: "paused", tokenBudget: 1000, tokensUsed: 700 },
  });
  expect(f.app.requests().filter((r) => r.method === "thread/goal/set")).toEqual([
    expect.objectContaining({ params: { threadId: "thread-1", status: "paused" } }),
  ]);
  expect(f.app.requests().filter((r) => r.method === "turn/start")).toEqual([]);
  f.app.assertNoErrors();
});

test("Stop drains a queued native goal turn before acknowledging shutdown", async () => {
  const f = goalFixture({ runningTurn: true });
  await f.session.connect();
  await f.session.close();
  expect(f.goal().status).toBe("paused");
  expect(f.app.requests()).toContainEqual(
    expect.objectContaining({
      method: "turn/interrupt",
      params: { threadId: "thread-1", turnId: "queued-goal-turn" },
    }),
  );
  f.app.assertNoErrors();
});

test("a rejected native pause remains fenced through a fresh session and cannot reconnect", async () => {
  const f = goalFixture({ refusePause: true });
  await f.session.connect();
  await expect(f.session.close()).rejects.toThrow(/unconfirmed/i);
  const handle = f.session.describePersistence();
  expect(handle?.metadata.runtimeCleanupUnconfirmed).toBe(true);
  expect(await f.session.inspectRecoveryGoal()).toMatchObject({ kind: "not_recorded" });
  await expect(f.session.close()).rejects.toThrow(/unconfirmed/i);
  const spawn = vi.fn(async () => f.app.child);
  const restored = new CodexAppServerAgentSession(
    { provider: "codex", cwd: process.cwd(), model: "gpt-6-luna" },
    handle,
    createTestLogger(),
    spawn,
    {},
    false,
    true,
  );
  await expect(restored.connect()).rejects.toThrow(/unconfirmed/i);
  expect(spawn).not.toHaveBeenCalled();
  f.app.assertNoErrors();
});

test("native goal notifications invalidate recovery even when the objective text is unchanged", async () => {
  const f = goalFixture();
  await f.session.connect();
  try {
    const observed = await f.session.inspectRecoveryGoal();
    const notify = (threadId: string, method = "thread/goal/updated") =>
      f.app.child.stdout.write(
        `${JSON.stringify({ method, params: { threadId, turnId: null, goal: originalGoal } })}\n`,
      );
    notify("a-delegated-thread");
    expect(f.session.getRecoveryGoalRevision()).toBe(observed.revision);
    notify("thread-1");
    expect(f.session.getRecoveryGoalRevision()).not.toBe(observed.revision);
    const next = f.session.getRecoveryGoalRevision();
    notify("thread-1", "thread/goal/cleared");
    expect(f.session.getRecoveryGoalRevision()).not.toBe(next);
  } finally {
    await f.session.close();
  }
});

test.each([false, true])(
  "Stop detects only an existing goal-capable Codex runtime (goals=%s)",
  async (goalsEnabled) => {
    const app = createFakeCodexAppServer();
    const spawn = vi.fn(async () => app.child);
    const session = new CodexAppServerAgentSession(
      { provider: "codex", cwd: process.cwd(), model: "gpt-6-luna" },
      null,
      createTestLogger(),
      spawn,
      {},
      false,
      goalsEnabled,
    );
    expect(session.hasUnsettledGoalWork()).toBe(false);
    expect(spawn).not.toHaveBeenCalled();
    try {
      await session.connect();
      expect(session.hasUnsettledGoalWork()).toBe(goalsEnabled);
      expect(app.requests().filter((request) => request.method === "turn/start")).toEqual([]);
    } finally {
      await session.close();
    }
    expect(session.hasUnsettledGoalWork()).toBe(false);
    expect(spawn).toHaveBeenCalledTimes(1);
    app.assertNoErrors();
  },
);
