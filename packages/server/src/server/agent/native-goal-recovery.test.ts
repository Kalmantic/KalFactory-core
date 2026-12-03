import { expect, test } from "vitest";
import {
  NativeGoalRecoveryPlanSchema,
  planNativeGoalRecovery,
  settleNativeGoalRecovery,
} from "./native-goal-recovery.js";
import type { AgentRecoveryGoalObservation } from "./agent-sdk-types.js";

const observation: Extract<AgentRecoveryGoalObservation, { kind: "recorded" }> = {
  kind: "recorded",
  revision: "native-epoch-1",
  goal: {
    sessionId: "source-thread",
    objective: "Finish the approved report",
    status: "usage_limited",
    tokenBudget: 1000,
    tokensUsed: 700,
    timeUsedSeconds: 12,
    createdAt: 100,
    updatedAt: 110,
  },
};

test("a native goal handoff retains its canonical identity and spends only the remaining tokens", () => {
  expect(
    planNativeGoalRecovery(
      observation,
      { id: "approved-goal", revision: "intent-1" },
      { goal: true, tokens: true },
    ),
  ).toMatchObject({
    kind: "ready",
    plan: {
      id: "approved-goal",
      revision: "intent-1",
      objective: observation.goal.objective,
      tokenBudget: 1000,
      tokensUsed: 700,
      nativeTokenBudget: 300,
      timeUsedSeconds: 12,
    },
  });
});

test("usage settled during shutdown reduces the destination budget before creation", () => {
  const initial = planNativeGoalRecovery(
    observation,
    { id: "approved-goal", revision: "intent-1" },
    { goal: true, tokens: true },
  );
  if (initial.kind !== "ready") throw new Error("Expected source admission");
  expect(
    settleNativeGoalRecovery(observation, initial.plan, {
      version: 1,
      revisionBefore: observation.revision,
      before: observation,
      after: {
        kind: "recorded",
        goal: {
          ...observation.goal,
          status: "paused",
          tokensUsed: 760,
          timeUsedSeconds: 15,
          updatedAt: 120,
        },
      },
    }),
  ).toMatchObject({
    kind: "ready",
    plan: {
      id: "approved-goal",
      tokenBudget: 1000,
      tokensUsed: 760,
      nativeTokenBudget: 240,
      timeUsedSeconds: 15,
    },
  });
});

test("a structured owner goal supplies identity without leaking owner-only fields into the native plan", () => {
  const ownerGoal = {
    kind: "recorded",
    id: "factory:station",
    revision: "lease-1",
    objective: observation.goal.objective,
    status: "active",
  };
  const result = planNativeGoalRecovery(observation, ownerGoal, { goal: true, tokens: true });
  expect(result).toMatchObject({
    kind: "ready",
    plan: { id: ownerGoal.id, revision: ownerGoal.revision, nativeTokenBudget: 300 },
  });
});

test.each([
  { tokenBudget: null, nativeTokenBudget: 300 },
  { tokenBudget: 1000, nativeTokenBudget: null },
  { tokenBudget: 1000, nativeTokenBudget: 1000 },
  { tokenBudget: 700, nativeTokenBudget: 0 },
])("rejects inconsistent persisted remaining limits: %j", (limits) => {
  expect(
    NativeGoalRecoveryPlanSchema.safeParse({
      id: "goal",
      revision: "1",
      objective: "Finish",
      tokensUsed: 700,
      timeUsedSeconds: 12,
      ...limits,
    }).success,
  ).toBe(false);
});

test.each(["paused", "completed", "blocked", "budget_limited"] as const)(
  "%s goals cannot be reopened by recovery",
  (status) => {
    expect(
      planNativeGoalRecovery(
        { ...observation, goal: { ...observation.goal, status } },
        { id: "goal", revision: "1" },
        { goal: true, tokens: true },
      ),
    ).toMatchObject({
      kind: "blocked",
      reason: status === "budget_limited" ? "budget_exhausted" : "goal_inactive",
    });
  },
);

test("missing state and unsupported finite enforcement never become unbounded", () => {
  expect(
    planNativeGoalRecovery(
      { kind: "not_recorded" },
      { id: "goal", revision: "1" },
      { goal: true, tokens: true },
    ),
  ).toEqual({ kind: "blocked", reason: "goal_not_recorded" });
  expect(
    planNativeGoalRecovery(
      observation,
      { id: "goal", revision: "1" },
      { goal: true, tokens: false },
    ),
  ).toEqual({ kind: "blocked", reason: "limits_not_checked" });
});

test.each([
  { reason: "goal_not_recorded", change: { tokensUsed: 699 } },
  { reason: "goal_not_recorded", change: { updatedAt: 109 } },
  { reason: "goal_not_recorded", change: { objective: "Newer goal" } },
  { reason: "budget_exhausted", change: { tokensUsed: 1000 } },
])(
  "a changed or exhausted shutdown receipt cannot authorize native creation: %j",
  ({ reason, change }) => {
    const initial = planNativeGoalRecovery(
      observation,
      { id: "goal", revision: "1" },
      { goal: true, tokens: true },
    );
    if (initial.kind !== "ready") throw new Error("Expected initial plan");
    expect(
      settleNativeGoalRecovery(observation, initial.plan, {
        version: 1,
        revisionBefore: observation.revision,
        before: observation,
        after: { kind: "recorded", goal: { ...observation.goal, status: "paused", ...change } },
      }),
    ).toEqual({ kind: "blocked", reason });
  },
);
