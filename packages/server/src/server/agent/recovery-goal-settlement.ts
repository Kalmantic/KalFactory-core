import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { StoredAgentRecord } from "./agent-storage.js";
import { NativeGoalRecoveryStopReceiptSchema } from "./native-goal-recovery.js";
import { recoveryControlRevisionOf } from "./recovery-turn-owner.js";

export const RecoveryGoalSettlementClaimSchema = z
  .object({
    version: z.literal(1),
    requestId: z.string(),
    fence: z.string(),
    controlRevision: z.string(),
    stateDigest: z.string(),
    pluginId: z.string().optional(),
    expected: NativeGoalRecoveryStopReceiptSchema.shape.after,
  })
  .strict();
export type RecoveryGoalSettlementClaim = z.infer<typeof RecoveryGoalSettlementClaimSchema>;

export function assertRecoveryGoalSettlementResult(
  claim: RecoveryGoalSettlementClaim,
  observation: import("./agent-sdk-types.js").AgentRecoveryGoalObservation,
): void {
  if (
    claim.expected.kind !== "recorded" ||
    claim.expected.goal.status !== "paused" ||
    observation.kind !== "recorded" ||
    observation.goal.status !== "completed" ||
    observation.goal.updatedAt < claim.expected.goal.updatedAt ||
    !isDeepStrictEqual(
      { ...observation.goal, status: "paused", updatedAt: claim.expected.goal.updatedAt },
      claim.expected.goal,
    )
  )
    throw Error("Native goal completion changed its identity, budget or usage");
}

/** Ignore only the two fences owned by this claim and unrelated display timestamps. */
export function recoveryGoalSettlementStateDigest(record: StoredAgentRecord): string {
  const {
    runtimeCleanupUnconfirmed: _cleanup,
    runtimeSessionHandoffUnconfirmed: _startup,
    ...metadata
  } = record.persistence?.metadata ?? {};
  return createHash("sha256")
    .update(
      JSON.stringify([
        record.provider,
        record.config,
        record.cwd,
        record.workspaceId,
        record.labels,
        record.persistence?.provider,
        record.persistence?.sessionId,
        metadata,
        record.recoveryOwner,
        record.recoveryHandoffs,
        record.recoveryTurnResults,
        record.recoveryResultTimes,
      ]),
    )
    .digest("hex");
}

export function assertRecoveryGoalSettlementClaim(
  record: StoredAgentRecord | null,
  claim: RecoveryGoalSettlementClaim,
  requireCurrentOwner = true,
): asserts record is StoredAgentRecord {
  if (
    !record ||
    record.lastStatus !== "closed" ||
    record.archivedAt ||
    !isDeepStrictEqual(record.recoveryGoalSettlement, claim) ||
    record.persistence?.metadata?.runtimeCleanupUnconfirmed !== true ||
    record.persistence.metadata.runtimeSessionHandoffUnconfirmed !== true ||
    recoveryGoalSettlementStateDigest(record) !== claim.stateDigest ||
    (requireCurrentOwner && recoveryControlRevisionOf(record) !== claim.controlRevision)
  )
    throw Error("The saved goal settlement no longer owns this conversation");
}
