import { z } from "zod";

const Amount = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const RecoveryLimitSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("unbounded") }).strict(),
  z.object({ kind: z.literal("not_recorded") }).strict(),
  z.object({ kind: z.literal("recorded"), limit: Amount, used: Amount }).strict(),
]);
export const RecoveryConstraintsSchema = z
  .object({
    goal: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("none") }).strict(),
      z.object({ kind: z.literal("not_recorded") }).strict(),
      z
        .object({
          kind: z.literal("recorded"),
          id: z.string().min(1).max(512),
          /** User/owner intent revision; usage updates must not create a new budget scope. */
          revision: z.string().min(1).max(512),
          objective: z.string().min(1).max(64_000),
          status: z.enum([
            "active",
            "usage_limited",
            "paused",
            "blocked",
            "budget_limited",
            "completed",
          ]),
        })
        .strict(),
    ]),
    tokens: RecoveryLimitSchema,
    spendMicros: RecoveryLimitSchema,
    attempts: RecoveryLimitSchema,
    deadline: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("unbounded") }).strict(),
      z.object({ kind: z.literal("not_recorded") }).strict(),
      z.object({ kind: z.literal("recorded"), at: Amount }).strict(),
    ]),
    pin: z
      .object({ kind: z.enum(["preferred", "required"]), binding: z.string().min(1).max(1024) })
      .strict(),
    allowedModels: z.array(z.string().min(1).max(1024)).max(500).nullable(),
    independentReview: z
      .object({ required: z.boolean(), authorClass: z.string().nullable() })
      .strict(),
  })
  .strict();
export type RecoveryConstraints = z.infer<typeof RecoveryConstraintsSchema>;

export const RecoveryConstraintBlockSchema = z.enum([
  "goal_not_recorded",
  "goal_inactive",
  "budget_not_recorded",
  "budget_exhausted",
  "limits_not_checked",
  "pin_required",
  "model_not_allowed",
  "review_not_independent",
]);
export type RecoveryConstraintBlock = z.infer<typeof RecoveryConstraintBlockSchema>;
export const recoveryConstraintMessages: Record<RecoveryConstraintBlock, string> = {
  goal_not_recorded: "Goal state: not recorded. Your conversation and partial work are retained.",
  goal_inactive:
    "The goal is paused, blocked, complete or budget-limited. Automatic continuation was withheld.",
  budget_not_recorded: "Remaining budget: not recorded. A fresh session cannot reset a task limit.",
  budget_exhausted:
    "The original task budget, deadline or attempt limit was reached. Automatic continuation was withheld.",
  limits_not_checked:
    "Replacement goal and budget enforcement: not checked. No replacement was started.",
  pin_required: "The required model is unavailable. Change the pin or wait for its quota to reset.",
  model_not_allowed: "The replacement is outside this run's approved model pool.",
  review_not_independent:
    "An independent Checker is required. The selected replacement cannot satisfy that requirement.",
};
export const RecoveryTargetEnforcementSchema = z
  .object({
    binding: z.string().min(1).max(1024),
    independenceClass: z.string().nullable(),
    goal: z.boolean(),
    tokens: z.boolean(),
    spendMicros: z.boolean(),
    attempts: z.boolean(),
    deadline: z.boolean(),
  })
  .strict();
export type RecoveryTargetEnforcement = z.infer<typeof RecoveryTargetEnforcementSchema>;
export type RecoveryAdmission =
  | { kind: "blocked"; reason: RecoveryConstraintBlock }
  | {
      kind: "ready";
      remaining: {
        tokens: number | null;
        spendMicros: number | null;
        attempts: number | null;
        deadlineAt: number | null;
      };
    };

/** All owners use the same rule; an absent observation never means unlimited. */
export function evaluateRecoveryAdmission(
  constraints: RecoveryConstraints,
  target: RecoveryTargetEnforcement | null,
  now: number,
): RecoveryAdmission {
  if (constraints.goal.kind === "not_recorded")
    return { kind: "blocked", reason: "goal_not_recorded" };
  if (
    constraints.goal.kind === "recorded" &&
    !["active", "usage_limited"].includes(constraints.goal.status)
  )
    return { kind: "blocked", reason: "goal_inactive" };
  const limits = [constraints.tokens, constraints.spendMicros, constraints.attempts];
  if (
    limits.some((limit) => limit.kind === "not_recorded") ||
    constraints.deadline.kind === "not_recorded"
  )
    return { kind: "blocked", reason: "budget_not_recorded" };
  if (
    limits.some((limit) => limit.kind === "recorded" && limit.used >= limit.limit) ||
    (constraints.deadline.kind === "recorded" && now >= constraints.deadline.at)
  )
    return { kind: "blocked", reason: "budget_exhausted" };
  const rejected = target && targetFailure(constraints, target);
  if (rejected) return { kind: "blocked", reason: rejected };
  const remaining = (limit: RecoveryConstraints["tokens"]) =>
    limit.kind === "recorded" ? limit.limit - limit.used : null;
  return {
    kind: "ready",
    remaining: {
      tokens: remaining(constraints.tokens),
      spendMicros: remaining(constraints.spendMicros),
      attempts: remaining(constraints.attempts),
      deadlineAt: constraints.deadline.kind === "recorded" ? constraints.deadline.at : null,
    },
  };
}

function targetFailure(
  constraints: RecoveryConstraints,
  target: RecoveryTargetEnforcement,
): RecoveryConstraintBlock | null {
  const bindingFailure = targetBindingFailure(constraints, target);
  if (bindingFailure) return bindingFailure;
  if (
    (constraints.goal.kind === "recorded" && !target.goal) ||
    (constraints.tokens.kind === "recorded" && !target.tokens) ||
    (constraints.spendMicros.kind === "recorded" && !target.spendMicros) ||
    (constraints.attempts.kind === "recorded" && !target.attempts) ||
    (constraints.deadline.kind === "recorded" && !target.deadline)
  )
    return "limits_not_checked";
  return null;
}

function targetBindingFailure(
  constraints: RecoveryConstraints,
  target: RecoveryTargetEnforcement,
): RecoveryConstraintBlock | null {
  if (constraints.pin.kind === "required" && target.binding !== constraints.pin.binding)
    return "pin_required";
  if (constraints.allowedModels && !constraints.allowedModels.includes(target.binding))
    return "model_not_allowed";
  if (
    constraints.independentReview.required &&
    (!constraints.independentReview.authorClass ||
      !target.independenceClass ||
      target.independenceClass === constraints.independentReview.authorClass)
  )
    return "review_not_independent";
  return null;
}
/** Consumes existing evidence only. Acceptance grants no native turn or goal activation. */
export function evaluateRecordedResultAcceptance(
  constraints: RecoveryConstraints,
  target: RecoveryTargetEnforcement,
  observedAt: number | undefined,
  now: number,
): { kind: "accepted" } | { kind: "blocked"; reason: RecoveryConstraintBlock } {
  if (constraints.goal.kind === "not_recorded")
    return { kind: "blocked", reason: "goal_not_recorded" };
  if (
    constraints.goal.kind === "recorded" &&
    !["active", "usage_limited", "completed"].includes(constraints.goal.status)
  )
    return { kind: "blocked", reason: "goal_inactive" };
  const limits = [constraints.tokens, constraints.spendMicros, constraints.attempts];
  if (
    observedAt === undefined ||
    !Number.isSafeInteger(observedAt) ||
    observedAt < 0 ||
    observedAt > now ||
    limits.some((limit) => limit.kind === "not_recorded") ||
    constraints.deadline.kind === "not_recorded"
  )
    return { kind: "blocked", reason: "budget_not_recorded" };
  if (
    limits.some((limit) => limit.kind === "recorded" && limit.used > limit.limit) ||
    (constraints.deadline.kind === "recorded" && observedAt > constraints.deadline.at)
  )
    return { kind: "blocked", reason: "budget_exhausted" };
  const reason = targetBindingFailure(constraints, target);
  return reason ? { kind: "blocked", reason } : { kind: "accepted" };
}
