import { expect, test } from "vitest";
import {
  evaluateRecoveryAdmission,
  evaluateRecordedResultAcceptance,
  RecoveryConstraintsSchema,
  type RecoveryConstraints,
  type RecoveryTargetEnforcement,
} from "./agent-recovery-constraints.js";

function task(): RecoveryConstraints {
  return {
    goal: {
      kind: "recorded",
      id: "original-goal",
      revision: "user-goal-1",
      objective: "Finish the report",
      status: "usage_limited",
    },
    tokens: { kind: "recorded", limit: 100, used: 70 },
    spendMicros: { kind: "recorded", limit: 1000, used: 200 },
    attempts: { kind: "recorded", limit: 4, used: 1 },
    deadline: { kind: "recorded", at: 2000 },
    pin: { kind: "preferred", binding: "claude/haiku" },
    allowedModels: ["codex/luna"],
    independentReview: { required: true, authorClass: "anthropic-claude" },
  };
}
const target: RecoveryTargetEnforcement = {
  binding: "codex/luna",
  independenceClass: "openai-codex",
  goal: true,
  tokens: true,
  spendMicros: true,
  attempts: true,
  deadline: true,
};

test("remaining limits retain original usage and absolute deadline", () => {
  const original = task();
  expect(evaluateRecoveryAdmission(original, target, 1000)).toEqual({
    kind: "ready",
    remaining: { tokens: 30, spendMicros: 800, attempts: 3, deadlineAt: 2000 },
  });
  expect(original).toEqual(task());
});
test.each(["paused", "blocked", "completed", "budget_limited"] as const)(
  "%s goals do not reopen",
  (status) => {
    const input = task();
    if (input.goal.kind !== "recorded") throw new Error("Missing fixture goal");
    input.goal.status = status;
    expect(evaluateRecoveryAdmission(input, target, 1000)).toEqual({
      kind: "blocked",
      reason: "goal_inactive",
    });
  },
);
test.each(["tokens", "spendMicros", "attempts"] as const)(
  "unknown %s cannot become unlimited",
  (key) => {
    const input = task();
    input[key] = { kind: "not_recorded" };
    expect(evaluateRecoveryAdmission(input, target, 1000)).toEqual({
      kind: "blocked",
      reason: "budget_not_recorded",
    });
  },
);
test.each(["tokens", "spendMicros", "attempts"] as const)("exhausted %s stops admission", (key) => {
  const input = task();
  input[key] = { kind: "recorded", limit: 1, used: 1 };
  expect(evaluateRecoveryAdmission(input, target, 1000)).toEqual({
    kind: "blocked",
    reason: "budget_exhausted",
  });
});
test("the deadline includes time spent selecting and stopping providers", () => {
  expect(evaluateRecoveryAdmission(task(), target, 2000)).toEqual({
    kind: "blocked",
    reason: "budget_exhausted",
  });
});
test.each(["goal", "tokens", "spendMicros", "attempts", "deadline"] as const)(
  "unverified %s enforcement withholds replacement",
  (key) => {
    expect(evaluateRecoveryAdmission(task(), { ...target, [key]: false }, 1000)).toEqual({
      kind: "blocked",
      reason: "limits_not_checked",
    });
  },
);
test("a required pin and independent review remain constraints", () => {
  const input = task();
  input.pin.kind = "required";
  expect(evaluateRecoveryAdmission(input, target, 1000)).toEqual({
    kind: "blocked",
    reason: "pin_required",
  });
  input.pin.kind = "preferred";
  expect(
    evaluateRecoveryAdmission(input, { ...target, independenceClass: "anthropic-claude" }, 1000),
  ).toEqual({ kind: "blocked", reason: "review_not_independent" });
  expect(evaluateRecoveryAdmission(input, { ...target, independenceClass: null }, 1000)).toEqual({
    kind: "blocked",
    reason: "review_not_independent",
  });
});
test("unapproved targets and missing goals remain explicit", () => {
  const input = task();
  expect(evaluateRecoveryAdmission(input, { ...target, binding: "pi/flash" }, 1000)).toEqual({
    kind: "blocked",
    reason: "model_not_allowed",
  });
  input.goal = { kind: "not_recorded" };
  expect(evaluateRecoveryAdmission(input, target, 1000)).toEqual({
    kind: "blocked",
    reason: "goal_not_recorded",
  });
});
test("invalid counters and missing budget fields are rejected at the contract boundary", () => {
  for (const used of [-1, Number.NaN, Number.POSITIVE_INFINITY, 0.5, Number.MAX_SAFE_INTEGER + 1])
    expect(
      RecoveryConstraintsSchema.safeParse({
        ...task(),
        tokens: { kind: "recorded", limit: 100, used },
      }).success,
    ).toBe(false);
  const { tokens: _missing, ...rest } = task();
  expect(RecoveryConstraintsSchema.safeParse(rest).success).toBe(false);
});

test("recorded output may be accepted after its deadline without admitting another turn or resetting limits", () => {
  const original = task();
  original.tokens = { kind: "recorded", limit: 100, used: 100 };
  original.attempts = { kind: "recorded", limit: 4, used: 4 };
  const before = structuredClone(original);
  expect(evaluateRecordedResultAcceptance(original, target, 1500, 3000)).toEqual({
    kind: "accepted",
  });
  expect(evaluateRecoveryAdmission(original, target, 3000)).toEqual({
    kind: "blocked",
    reason: "budget_exhausted",
  });
  expect(original).toEqual(before);
});

test.each([
  "missing time",
  "future time",
  "late result",
  "unknown budget",
  "overspent",
  "changed pin",
  "removed model",
  "dependent Checker",
  "paused goal",
])("recorded %s evidence cannot bypass current acceptance constraints", (kind) => {
  const input = task();
  let observedAt: number | undefined = 1500,
    reason = "budget_exhausted";
  if (kind === "missing time") {
    observedAt = undefined;
    reason = "budget_not_recorded";
  }
  if (kind === "future time") {
    observedAt = 3001;
    reason = "budget_not_recorded";
  }
  if (kind === "late result") observedAt = 2001;
  if (kind === "unknown budget") {
    input.tokens = { kind: "not_recorded" };
    reason = "budget_not_recorded";
  }
  if (kind === "overspent") input.tokens = { kind: "recorded", used: 101, limit: 100 };
  if (kind === "changed pin") {
    input.pin = { kind: "required", binding: "claude/haiku" };
    reason = "pin_required";
  }
  if (kind === "removed model") {
    input.allowedModels = [];
    reason = "model_not_allowed";
  }
  if (kind === "dependent Checker") {
    input.independentReview.authorClass = "openai-codex";
    reason = "review_not_independent";
  }
  if (kind === "paused goal" && input.goal.kind === "recorded") {
    input.goal.status = "paused";
    reason = "goal_inactive";
  }
  expect(evaluateRecordedResultAcceptance(input, target, observedAt, 3000)).toEqual({
    kind: "blocked",
    reason,
  });
});
test("accepting recorded output never claims missing enforcement for a new turn", () => {
  const input = task(),
    readTarget = {
      ...target,
      tokens: false,
      spendMicros: false,
      goal: false,
      deadline: false,
      attempts: false,
    };
  expect(evaluateRecordedResultAcceptance(input, readTarget, 1000, 1500)).toEqual({
    kind: "accepted",
  });
  expect(evaluateRecoveryAdmission(input, readTarget, 1500)).toEqual({
    kind: "blocked",
    reason: "limits_not_checked",
  });
});
