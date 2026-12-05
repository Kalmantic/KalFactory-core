import { expect, test } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { CodexAppServerAgentSession } from "./codex-app-server-agent.js";
import { createFakeCodexAppServer } from "./codex/test-utils/fake-app-server.js";
import { FACTORY_CODEX_GOAL_COMMAND } from "./codex/factory-goal-control.js";

function fixture(handlers: Parameters<typeof createFakeCodexAppServer>[0] = {}) {
  let goal: {
    objective: string;
    status: string;
    tokenBudget?: number;
    threadId?: string;
    tokensUsed?: number;
    timeUsedSeconds?: number;
    createdAt?: number;
    updatedAt?: number;
  } | null = null;
  const app = createFakeCodexAppServer({
    "thread/goal/get": () => ({ goal }),
    "thread/goal/set": (input) => {
      goal = {
        threadId: "thread-1",
        tokensUsed: 0,
        timeUsedSeconds: 0,
        createdAt: 1000,
        updatedAt: 1000,
        ...goal!,
        ...(input as typeof goal),
      };
      return { goal };
    },
    ...handlers,
    "turn/steer": () => ({ turnId: "native-review" }),
    "thread/read": () => ({ thread: { id: "thread-1", status: { type: "idle" }, turns: [] } }),
  });
  const session = new CodexAppServerAgentSession(
    { provider: "codex", cwd: process.cwd(), model: "gpt-6-luna" },
    null,
    createTestLogger(),
    async () => app.child,
    {},
    false,
    true,
  );
  const goalId = "factory:review:checker:g1";
  const control = async (operation: "start" | "complete", deferActivation?: boolean) => {
    const command = session.tryHandleOutOfBand(
      FACTORY_CODEX_GOAL_COMMAND +
        JSON.stringify({
          operation,
          ...(deferActivation ? { deferActivation } : {}),
          goalId,
          objective: "Read the captured page and return a Phase 1 request",
          tokenBudget: 1000,
        }),
    );
    expect(command).not.toBeNull();
    await command!.run({ emit: () => {} });
  };
  return { session, app, control, goalId, goal: () => goal };
}

test("an accepted conversation message within the active Checker turn preserves its goal handoff and budget", async () => {
  const f = fixture();
  try {
    await f.control("start");
    const { turnId } = await f.session.startTurn("Review the captured page", {
      clientMessageId: f.goalId,
    });
    f.app.startsTurn({ threadId: "thread-1", turnId: "native-review" });
    await new Promise((resolve) => setImmediate(resolve));
    expect(
      await f.session.steerActiveTurn("Looks like all worked nice", {
        expectedTurnId: turnId,
        clientMessageId: "user-conversation",
        clearPendingPermissions: false,
      }),
    ).toEqual({ status: "accepted" });
    f.app.completeTurn({ threadId: "thread-1" });
    await f.control("complete");
    expect(f.goal()).toMatchObject({ status: "complete", tokenBudget: 1000 });
    expect(f.app.requests().filter((r) => r.method === "turn/steer")).toHaveLength(1);
    expect(f.app.requests().filter((r) => r.method === "thread/goal/set")).toHaveLength(2);
    f.app.assertNoErrors();
  } finally {
    await f.session.close();
  }
});

test("an unavailable steer cannot revoke an unchanged Factory goal", async () => {
  const f = fixture();
  try {
    await f.control("start");
    expect(
      await f.session.steerActiveTurn("Looks good", {
        expectedTurnId: "stale-turn",
        clientMessageId: "unadmitted-message",
      }),
    ).toEqual({ status: "unavailable" });
    await f.control("complete");
    expect(f.goal()).toMatchObject({ status: "complete", tokenBudget: 1000 });
    expect(f.app.requests().filter((r) => r.method === "turn/steer")).toHaveLength(0);
  } finally {
    await f.session.close();
  }
});

test("a new conversation turn still supersedes the Factory goal and cannot be completed by its old owner", async () => {
  const f = fixture();
  try {
    await f.control("start");
    await f.session.startTurn("Start another task", { clientMessageId: "new-user-task" });
    f.app.startsTurn({ threadId: "thread-1", turnId: "native-review" });
    f.app.completeTurn({ threadId: "thread-1" });
    await expect(f.control("complete")).rejects.toThrow("newer goal was preserved");
    expect(f.goal()).toMatchObject({ status: "active", tokenBudget: 1000 });
    expect(f.app.requests().filter((r) => r.method === "thread/goal/set")).toHaveLength(1);
  } finally {
    await f.session.close();
  }
});

test("a deferred Checker goal activates only after its structured task is acknowledged", async () => {
  const f = fixture();
  try {
    await f.control("start", true);
    expect(f.goal()).toMatchObject({ status: "paused", tokenBudget: 1000 });
    const schema = { type: "object", properties: { verdict: { type: "string" } } };
    await f.session.startTurn("Review the captured page", {
      clientMessageId: f.goalId,
      outputSchema: schema,
    });
    expect(f.goal()).toMatchObject({ status: "active", tokenBudget: 1000 });
    const starts = f.app
      .requests()
      .filter((r) => r.method === "turn/start" || r.method === "thread/goal/set");
    expect(starts.map((r) => [r.method, (r.params as Record<string, unknown>).status])).toEqual([
      ["thread/goal/set", "paused"],
      ["turn/start", undefined],
      ["thread/goal/set", "active"],
    ]);
    f.app.startsTurn({ threadId: "thread-1", turnId: "native-review" });
    f.app.completeTurn({ threadId: "thread-1" });
    await f.control("complete");
    expect(f.goal()).toMatchObject({ status: "complete", tokenBudget: 1000 });
  } finally {
    await f.session.close();
  }
});

test("a rejected structured task leaves the prepared goal paused without autonomous work", async () => {
  const f = fixture({
    "turn/start": () => ({ __jsonRpcError: { code: -32000, message: "Task refused" } }),
  });
  try {
    await f.control("start", true);
    await expect(f.session.startTurn("Review", { clientMessageId: f.goalId })).rejects.toThrow(
      "Task refused",
    );
    expect(f.goal()).toMatchObject({ status: "paused", tokenBudget: 1000 });
    expect(f.app.requests().filter((r) => r.method === "thread/goal/set")).toHaveLength(1);
  } finally {
    await f.session.close();
  }
});

test("another user task cannot activate or complete a prepared Checker goal", async () => {
  const f = fixture();
  try {
    await f.control("start", true);
    await f.session.startTurn("A different user task", { clientMessageId: "another-task" });
    expect(f.goal()).toMatchObject({ status: "paused", tokenBudget: 1000 });
    await expect(f.control("complete")).rejects.toThrow("newer goal was preserved");
    expect(f.app.requests().filter((r) => r.method === "thread/goal/set")).toHaveLength(1);
  } finally {
    await f.session.close();
  }
});

test("Stop leaves a prepared Checker paused without ever starting its task", async () => {
  const f = fixture();
  await f.control("start", true);
  await f.session.close();
  expect(f.goal()).toMatchObject({ status: "paused", tokenBudget: 1000 });
  expect(f.app.requests().filter((r) => r.method === "turn/start")).toHaveLength(0);
  expect(f.app.requests().filter((r) => r.method === "thread/goal/set")).toHaveLength(1);
  f.app.assertNoErrors();
});
