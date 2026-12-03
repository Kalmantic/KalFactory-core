import { expect, test } from "vitest";
import { inspectCodexRecoveryGoal } from "./recovery-goal.js";

const goal = {
  threadId: "thread-1",
  objective: "Finish the original goal",
  status: "usageLimited",
  tokenBudget: 100,
  tokensUsed: 70,
  timeUsedSeconds: 12,
  createdAt: 1000,
  updatedAt: 2000,
};
test("reads authoritative native budget evidence without creating or resuming a thread", async () => {
  const calls: unknown[] = [];
  expect(
    await inspectCodexRecoveryGoal({
      enabled: true,
      threadId: "thread-1",
      request: async (...args) => {
        calls.push(args);
        return { goal };
      },
    }),
  ).toEqual({
    kind: "recorded",
    goal: {
      sessionId: "thread-1",
      objective: goal.objective,
      status: "usage_limited",
      tokenBudget: 100,
      tokensUsed: 70,
      timeUsedSeconds: 12,
      createdAt: 1000,
      updatedAt: 2000,
    },
  });
  expect(calls).toEqual([["thread/goal/get", { threadId: "thread-1" }]]);
});
test("a missing transport does not reconnect or infer an unlimited budget", async () => {
  expect(await inspectCodexRecoveryGoal({ enabled: true, threadId: "thread-1" })).toEqual({
    kind: "not_recorded",
  });
});
test("a never-created thread needs no native work to prove there is no goal", async () => {
  expect(
    await inspectCodexRecoveryGoal({
      enabled: true,
      threadId: null,
      request: async () => {
        throw new Error("must not run");
      },
    }),
  ).toEqual({ kind: "none" });
});
test("null is an observed absence; null tokenBudget is an explicitly unbounded native limit", async () => {
  expect(
    await inspectCodexRecoveryGoal({
      enabled: true,
      threadId: "thread-1",
      request: async () => ({ goal: null }),
    }),
  ).toEqual({ kind: "none" });
  expect(
    await inspectCodexRecoveryGoal({
      enabled: true,
      threadId: "thread-1",
      request: async () => ({ goal: { ...goal, tokenBudget: null } }),
    }),
  ).toMatchObject({ kind: "recorded", goal: { tokenBudget: null, tokensUsed: 70 } });
});
test.each([
  { ...goal, tokenBudget: undefined },
  { ...goal, tokensUsed: undefined },
  { ...goal, threadId: "different-thread" },
  { ...goal, tokensUsed: -1 },
  { ...goal, status: "unknown-future-status" },
])("missing, mismatched or invalid native evidence stays unknown: %j", async (invalid) => {
  expect(
    await inspectCodexRecoveryGoal({
      enabled: true,
      threadId: "thread-1",
      request: async () => ({ goal: invalid }),
    }),
  ).toEqual({ kind: "not_recorded" });
});
test("provider inspection errors retain missing evidence without another request", async () => {
  let calls = 0;
  expect(
    await inspectCodexRecoveryGoal({
      enabled: true,
      threadId: "thread-1",
      request: async () => {
        calls++;
        throw new Error("unavailable");
      },
    }),
  ).toEqual({ kind: "not_recorded" });
  expect(calls).toBe(1);
});
