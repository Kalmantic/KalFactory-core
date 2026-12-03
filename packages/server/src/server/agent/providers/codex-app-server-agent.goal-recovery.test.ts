import { expect, test } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { CodexAppServerAgentSession } from "./codex-app-server-agent.js";
import { createFakeCodexAppServer } from "./codex/test-utils/fake-app-server.js";
import { FACTORY_CODEX_GOAL_COMMAND } from "./codex/factory-goal-control.js";
import type { AgentSessionConfig, AgentStreamEvent } from "../agent-sdk-types.js";

const plan = {
  id: "original-goal",
  revision: "original-intent",
  objective: "Finish the original report",
  tokenBudget: 1000,
  tokensUsed: 760,
  timeUsedSeconds: 12,
  nativeTokenBudget: 240,
};
interface FakeGoal {
  threadId: string;
  objective: string;
  status: string;
  tokenBudget: number | null;
  tokensUsed: number;
  timeUsedSeconds: number;
  createdAt: number;
  updatedAt: number;
}
function fixture(
  ignoreBudget = false,
  initialGoal: FakeGoal | null = null,
  isolated = false,
  automatic = false,
) {
  let goal = initialGoal;
  const app = createFakeCodexAppServer({
    ...(isolated
      ? {
          "config/read": () => ({
            config: { features: { hooks: false, plugins: false, apps: false }, mcp_servers: {} },
          }),
          "thread/loaded/list": () => ({ data: ["thread-1"] }),
          "thread/resume": () => ({
            __jsonRpcError: { code: -32600, message: "no rollout found for thread id thread-1" },
          }),
        }
      : {}),
    "thread/goal/get": () => ({ goal }),
    "thread/goal/set": (params) => {
      const p = params as { objective?: string; status: string; tokenBudget?: number | null };
      goal = {
        threadId: "thread-1",
        objective: p.objective ?? goal!.objective,
        status: p.status,
        tokenBudget: ignoreBudget ? null : (p.tokenBudget ?? goal?.tokenBudget ?? null),
        tokensUsed: goal?.tokensUsed ?? 0,
        timeUsedSeconds: goal?.timeUsedSeconds ?? 0,
        createdAt: 100,
        updatedAt: 110,
      };
      if (automatic && p.status === "active") {
        app.startsTurn({ threadId: "thread-1", turnId: "native-goal-turn" });
        app.child.stdout.write(
          `${JSON.stringify({ method: "codex/event/task_started", params: { threadId: "thread-1", msg: { type: "task_started", turn_id: "native-goal-turn", turn_attribution: { turn_id: "native-goal-turn", turn_trigger: "goal" } } } })}\n`,
        );
        app.says({ threadId: "thread-1", text: '{"ok":true}' });
        app.completeTurn({ threadId: "thread-1" });
      }
      return { goal };
    },
    "thread/read": () => ({ thread: { id: "thread-1", status: { type: "idle" }, turns: [] } }),
  });
  const config: AgentSessionConfig = {
    provider: "codex",
    cwd: process.cwd(),
    model: "gpt-6-luna",
    openkalsTools: "none",
    ...(isolated ? { nativeIntegrationPolicy: "explicit-only" as const } : {}),
  };
  const create = (
    handle: { sessionId: string; metadata?: Record<string, unknown> } | null = null,
  ) =>
    new CodexAppServerAgentSession(
      config,
      handle,
      createTestLogger(),
      async () => app.child,
      {},
      false,
      true,
    );
  return { app, create, config, goal: () => goal };
}

test("changed instructions require a new native acknowledgement before restoring an isolated goal", async () => {
  const f = fixture(false, null, true),
    session = f.create();
  try {
    await session.getRuntimeInfo();
    f.config.systemPrompt = "Use the newly authorized task context";
    await expect(
      session.restoreRecoveryGoal(
        { plan, requestId: "recovery-dispatch", factory: true },
        async () => {},
      ),
    ).rejects.toThrow("no rollout found");
    expect(f.app.requests().filter((request) => request.method === "thread/resume")).toHaveLength(
      1,
    );
    expect(
      f.app
        .requests()
        .some((request) => request.method === "thread/goal/set" || request.method === "turn/start"),
    ).toBe(false);
  } finally {
    await session.close();
  }
  f.app.assertNoErrors();
});

test.each([false, true])(
  "goal activation owns the attributed first turn without a second dispatch (factory=%s)",
  async (factory) => {
    const f = fixture(false, null, true, true),
      session = f.create(),
      events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    try {
      await session.getRuntimeInfo();
      await session.restoreRecoveryGoal(
        {
          plan,
          requestId: "recovery-dispatch",
          factory,
          continuation: { prompt: "Retain the original task" },
        },
        async () => {},
      );
      expect(f.goal()).toMatchObject({ status: "paused", tokenBudget: 240, tokensUsed: 0 });
      expect(events.filter((e) => e.type === "turn_started")).toHaveLength(0);
      const result = await session.startTurn("Retain the original task", {
        clientMessageId: "recovery-dispatch",
        recoveryStartupAdmission: () => {},
      });
      expect(result.turnId).toBe("codex-turn-0");
      expect(
        events
          .filter((e) => e.type === "turn_started" || e.type === "turn_completed")
          .map((e) => [e.type, e.turnId]),
      ).toEqual([
        ["turn_started", result.turnId],
        ["turn_completed", result.turnId],
      ]);
      expect(f.app.requests().filter((r) => r.method === "turn/start")).toHaveLength(0);
      const writes = f.app.requests().filter((r) => r.method === "thread/goal/set");
      expect(writes).toHaveLength(2);
      expect(writes[1].params).toEqual({
        threadId: "thread-1",
        status: "active",
        origin: "automatic",
      });
      expect(await session.inspectRecoveryGoal()).toMatchObject({
        canonical: { id: plan.id, tokensUsed: 760, tokenBudget: 1000 },
      });
    } finally {
      await session.close();
    }
    f.app.assertNoErrors();
  },
);

test("acknowledged recovery keeps its exact native turn across closure and cold construction", async () => {
  const f = fixture(false, null, true, true),
    session = f.create();
  try {
    await session.restoreRecoveryGoal(
      {
        plan,
        requestId: "recovery-dispatch",
        factory: true,
        continuation: { prompt: "Retain the task" },
      },
      async () => {},
    );
    const result = await session.startTurn("Retain the task", {
      clientMessageId: "recovery-dispatch",
      recoveryStartupAdmission: () => {},
    });
    expect(session.describePersistence()?.metadata.codexRecoveryTurn).toEqual({
      version: 1,
      requestId: "recovery-dispatch",
      threadId: "thread-1",
      turnId: result.turnId,
      nativeTurnId: "native-goal-turn",
    });
    await session.close();
    const handle = session.describePersistence();
    expect(handle?.metadata.codexRecoveryTurn).toMatchObject({ closedAt: expect.any(Number) });
    const cold = f.create(handle);
    expect(cold.describePersistence()?.metadata.codexRecoveryTurn).toEqual(
      handle?.metadata.codexRecoveryTurn,
    );
    await cold.close();
    expect(f.app.requests().filter((request) => request.method === "turn/start")).toHaveLength(0);
  } finally {
    await session.close();
  }
});

test("Stop before activation leaves the prepared native goal paused and sends no task", async () => {
  const f = fixture(false, null, true, true),
    session = f.create();
  try {
    await session.restoreRecoveryGoal(
      {
        plan,
        requestId: "recovery-dispatch",
        factory: true,
        continuation: { prompt: "Retain the task" },
      },
      async () => {},
    );
    await expect(
      session.startTurn("Retain the task", {
        clientMessageId: "recovery-dispatch",
        recoveryStartupAdmission: () => {
          throw new Error("Stopped");
        },
      }),
    ).rejects.toThrow("Stopped");
    expect(f.goal()?.status).toBe("paused");
    expect(f.app.requests().filter((r) => r.method === "thread/goal/set")).toHaveLength(1);
    expect(f.app.requests().some((r) => r.method === "turn/start")).toBe(false);
  } finally {
    await session.close();
  }
});

test.each([false, true])(
  "a newly registered isolated thread restores its goal before any rollout exists (factory=%s)",
  async (factory) => {
    const f = fixture(false, null, true),
      session = f.create();
    try {
      await session.getRuntimeInfo();
      await session.restoreRecoveryGoal(
        { plan, requestId: "recovery-dispatch", factory },
        async () => {},
      );
      expect(await session.inspectRecoveryGoal()).toMatchObject({
        kind: "recorded",
        goal: { status: "active", tokenBudget: 240 },
        canonical: { id: plan.id, revision: plan.revision, tokensUsed: 760 },
      });
      const methods = f.app.requests().map((request) => request.method);
      expect(methods.filter((method) => method === "thread/start")).toHaveLength(1);
      expect(methods).not.toContain("thread/resume");
      expect(methods).not.toContain("turn/start");
    } finally {
      await session.close();
    }
    f.app.assertNoErrors();
  },
);

test.each([false, true])(
  "restores the canonical goal and only its remaining native budget (factory=%s)",
  async (factory) => {
    const f = fixture(),
      session = f.create();
    try {
      await session.restoreRecoveryGoal(
        { plan, requestId: "recovery-dispatch", factory },
        async () => {},
      );
      expect(f.goal()).toMatchObject({
        objective: plan.objective,
        tokenBudget: 240,
        status: "active",
      });
      expect(await session.inspectRecoveryGoal()).toMatchObject({
        kind: "recorded",
        canonical: { id: plan.id, revision: plan.revision, tokenBudget: 1000, tokensUsed: 760 },
      });
      expect(f.app.requests().some((request) => request.method === "turn/start")).toBe(false);
      if (factory) {
        await session
          .tryHandleOutOfBand(
            `${FACTORY_CODEX_GOAL_COMMAND}${JSON.stringify({ operation: "complete", goalId: "recovery-dispatch", objective: plan.objective })}`,
          )!
          .run({ emit: () => {} });
        expect(f.goal()?.status).toBe("complete");
      }
    } finally {
      await session.close();
    }
    expect(session.describePersistence()?.metadata?.nativeGoalRecovery).toMatchObject({
      version: 1,
      plan,
    });
    f.app.assertNoErrors();
  },
);

test("a provider that ignores the remaining token budget cannot acknowledge a goal restore", async () => {
  const f = fixture(true),
    session = f.create();
  try {
    await expect(
      session.restoreRecoveryGoal(
        { plan, requestId: "recovery-dispatch", factory: false },
        async () => {},
      ),
    ).rejects.toThrow(/not acknowledged/);
    expect(f.app.requests().some((request) => request.method === "turn/start")).toBe(false);
  } finally {
    await session.close();
  }
});

test("native usage and canonical totals survive cold resume and pause/resume without resetting the budget", async () => {
  const original = fixture(),
    session = original.create();
  await session.restoreRecoveryGoal(
    { plan, requestId: "dispatch", factory: false },
    async () => {},
  );
  original.goal()!.tokensUsed = 30;
  original.goal()!.timeUsedSeconds = 4;
  await session.close();
  const handle = JSON.parse(JSON.stringify(session.describePersistence()));
  const cold = fixture(false, structuredClone(original.goal())),
    resumed = cold.create(handle);
  try {
    await resumed.tryHandleOutOfBand("/goal resume")!.run({ emit: () => {} });
    expect(await resumed.inspectRecoveryGoal()).toMatchObject({
      kind: "recorded",
      canonical: { id: plan.id, revision: plan.revision, tokenBudget: 1000, tokensUsed: 790 },
    });
    expect(cold.goal()?.tokenBudget).toBe(240);
    await resumed.tryHandleOutOfBand("/goal pause")!.run({ emit: () => {} });
    expect(await resumed.inspectRecoveryGoal()).toMatchObject({
      kind: "recorded",
      goal: { status: "paused" },
      canonical: { tokensUsed: 790 },
    });
    expect(cold.app.requests().some((r) => r.method === "turn/start")).toBe(false);
  } finally {
    await resumed.close();
  }
  cold.app.assertNoErrors();
});
