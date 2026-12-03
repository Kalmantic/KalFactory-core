import { z } from "zod";
import type { AgentRecoveryGoalObservation } from "./agent-sdk-types.js";

const Amount = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const NativeGoalRecoveryPlanSchema = z
  .object({
    id: z.string().min(1).max(512),
    revision: z.string().min(1).max(256),
    objective: z.string().min(1).max(32_000),
    tokenBudget: Amount.nullable(),
    tokensUsed: Amount,
    timeUsedSeconds: Amount,
    /** The destination starts at zero usage; the original totals remain above. */
    nativeTokenBudget: Amount.nullable(),
  })
  .strict()
  .refine(
    (plan) =>
      plan.tokenBudget === null
        ? plan.nativeTokenBudget === null
        : plan.tokensUsed < plan.tokenBudget &&
          plan.nativeTokenBudget === plan.tokenBudget - plan.tokensUsed,
    "The destination budget must equal the recorded remaining budget",
  );
export type NativeGoalRecoveryPlan = z.infer<typeof NativeGoalRecoveryPlanSchema>;
export const NativeGoalRecoveryLineageSchema = z
  .object({
    version: z.literal(1),
    plan: NativeGoalRecoveryPlanSchema,
    nativeSessionId: z.string().min(1),
    nativeCreatedAt: Amount,
  })
  .strict();
export type NativeGoalRecoveryLineage = z.infer<typeof NativeGoalRecoveryLineageSchema>;

export function withNativeGoalLineage(
  observation: AgentRecoveryGoalObservation,
  raw: unknown,
): AgentRecoveryGoalObservation {
  if (raw === undefined) return observation;
  const parsed = NativeGoalRecoveryLineageSchema.safeParse(raw);
  if (!parsed.success || observation.kind !== "recorded")
    return { kind: "not_recorded", revision: observation.revision };
  const { plan, nativeSessionId, nativeCreatedAt } = parsed.data,
    { goal } = observation;
  if (
    goal.sessionId !== nativeSessionId ||
    goal.createdAt !== nativeCreatedAt ||
    goal.objective !== plan.objective ||
    goal.tokenBudget !== plan.nativeTokenBudget ||
    (plan.tokenBudget !== null && plan.nativeTokenBudget !== plan.tokenBudget - plan.tokensUsed)
  )
    return { kind: "not_recorded", revision: observation.revision };
  const totals = {
    id: plan.id,
    revision: plan.revision,
    tokenBudget: plan.tokenBudget,
    tokensUsed: plan.tokensUsed + goal.tokensUsed,
    timeUsedSeconds: plan.timeUsedSeconds + goal.timeUsedSeconds,
  };
  if (!Number.isSafeInteger(totals.tokensUsed) || !Number.isSafeInteger(totals.timeUsedSeconds))
    return { kind: "not_recorded", revision: observation.revision };
  return { ...observation, canonical: totals };
}
export interface NativeGoalRecoverySupport {
  goal: boolean;
  tokens: boolean;
  /** Native activation itself starts the continuation; it cannot use turn/start outputSchema. */
  activationStartsTurn?: boolean;
}
export type NativeGoalRecoveryBlock =
  | "goal_not_recorded"
  | "goal_inactive"
  | "budget_exhausted"
  | "limits_not_checked";

const RecordedGoal = z.object({
  kind: z.literal("recorded"),
  goal: z.object({
    sessionId: z.string(),
    objective: z.string(),
    status: z.enum(["active", "usage_limited", "paused", "blocked", "budget_limited", "completed"]),
    tokenBudget: Amount.nullable(),
    tokensUsed: Amount,
    timeUsedSeconds: Amount,
    createdAt: Amount,
    updatedAt: Amount,
  }),
});
export const NativeGoalRecoveryStopReceiptSchema = z.object({
  version: z.literal(1),
  revisionBefore: z.string(),
  before: RecordedGoal,
  after: RecordedGoal,
});
export type NativeGoalRecoveryStopReceipt = z.infer<typeof NativeGoalRecoveryStopReceiptSchema>;

export function settleNativeGoalRecovery(
  expected: AgentRecoveryGoalObservation,
  plan: NativeGoalRecoveryPlan,
  raw: unknown,
):
  | { kind: "ready"; plan: NativeGoalRecoveryPlan }
  | { kind: "blocked"; reason: NativeGoalRecoveryBlock } {
  const parsed = NativeGoalRecoveryStopReceiptSchema.safeParse(raw);
  if (
    !parsed.success ||
    expected.kind !== "recorded" ||
    parsed.data.revisionBefore !== expected.revision
  )
    return { kind: "blocked", reason: "goal_not_recorded" };
  const {
    before: { goal: before },
    after: { goal: after },
  } = parsed.data;
  if (
    [before, after].some(
      (goal) =>
        goal.sessionId !== expected.goal.sessionId ||
        goal.objective !== expected.goal.objective ||
        goal.createdAt !== expected.goal.createdAt ||
        goal.tokenBudget !== expected.goal.tokenBudget,
    ) ||
    before.tokensUsed < expected.goal.tokensUsed ||
    after.tokensUsed < before.tokensUsed ||
    before.timeUsedSeconds < expected.goal.timeUsedSeconds ||
    after.timeUsedSeconds < before.timeUsedSeconds ||
    before.updatedAt < expected.goal.updatedAt ||
    after.updatedAt < before.updatedAt
  )
    return { kind: "blocked", reason: "goal_not_recorded" };
  if (!["active", "usage_limited"].includes(before.status) || after.status !== "paused")
    return {
      kind: "blocked",
      reason: after.status === "budget_limited" ? "budget_exhausted" : "goal_inactive",
    };
  const tokensUsed = plan.tokensUsed + after.tokensUsed - expected.goal.tokensUsed;
  const timeUsedSeconds =
    plan.timeUsedSeconds + after.timeUsedSeconds - expected.goal.timeUsedSeconds;
  if (!Number.isSafeInteger(tokensUsed) || !Number.isSafeInteger(timeUsedSeconds))
    return { kind: "blocked", reason: "goal_not_recorded" };
  if (plan.tokenBudget !== null && tokensUsed >= plan.tokenBudget)
    return { kind: "blocked", reason: "budget_exhausted" };
  return {
    kind: "ready",
    plan: {
      ...plan,
      tokensUsed,
      timeUsedSeconds,
      nativeTokenBudget: plan.tokenBudget === null ? null : plan.tokenBudget - tokensUsed,
    },
  };
}

export function planNativeGoalRecovery(
  observation: AgentRecoveryGoalObservation,
  identity: { id: string; revision: string },
  support: NativeGoalRecoverySupport,
):
  | { kind: "none" }
  | { kind: "blocked"; reason: NativeGoalRecoveryBlock }
  | { kind: "ready"; plan: NativeGoalRecoveryPlan } {
  if (observation.kind === "none") return { kind: "none" };
  if (observation.kind !== "recorded") return { kind: "blocked", reason: "goal_not_recorded" };
  const { goal } = observation;
  const totals = observation.canonical ?? {
    ...identity,
    tokenBudget: goal.tokenBudget,
    tokensUsed: goal.tokensUsed,
    timeUsedSeconds: goal.timeUsedSeconds,
  };
  if (
    goal.status === "budget_limited" ||
    (totals.tokenBudget !== null && totals.tokensUsed >= totals.tokenBudget)
  )
    return { kind: "blocked", reason: "budget_exhausted" };
  if (!["active", "usage_limited"].includes(goal.status))
    return { kind: "blocked", reason: "goal_inactive" };
  if (!support.goal || (totals.tokenBudget !== null && !support.tokens))
    return { kind: "blocked", reason: "limits_not_checked" };
  const parsed = NativeGoalRecoveryPlanSchema.safeParse({
    id: totals.id,
    revision: totals.revision,
    tokenBudget: totals.tokenBudget,
    tokensUsed: totals.tokensUsed,
    timeUsedSeconds: totals.timeUsedSeconds,
    objective: goal.objective,
    nativeTokenBudget: totals.tokenBudget === null ? null : totals.tokenBudget - totals.tokensUsed,
  });
  if (!parsed.success || !observation.revision)
    return { kind: "blocked", reason: "goal_not_recorded" };
  return { kind: "ready", plan: parsed.data };
}
