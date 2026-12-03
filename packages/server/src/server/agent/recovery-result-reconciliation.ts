import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { StoredAgentRecord } from "./agent-storage.js";
import { NativeGoalRecoveryStopReceiptSchema } from "./native-goal-recovery.js";
import { CodexRecoveryTurnSchema } from "./providers/codex/recovery-turn-identity.js";
import { recoveryGoalSettlementStateDigest } from "./recovery-goal-settlement.js";
import {
  inspectClosedRecoveryOwner,
  recoveryControlRevisionOf,
  stoppedRecoveryGoal,
} from "./recovery-turn-owner.js";
import { inspectRecoveryTurnResultEvidence } from "./recovery-turn-result.js";

export const RecoveryResultClaimSchema = z
  .object({
    version: z.literal(1),
    requestId: z.string().min(1),
    fence: z.string().min(1),
    controlRevision: z.string().min(1),
    stateDigest: z.string().min(1),
    expected: NativeGoalRecoveryStopReceiptSchema.shape.after,
    native: CodexRecoveryTurnSchema.extend({
      closedAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    }).strict(),
  })
  .strict();
export type RecoveryResultClaim = z.infer<typeof RecoveryResultClaimSchema>;

/** Execution preflight, separate from historical result reads. */
export function recoveryResultCandidate(record: StoredAgentRecord | null, requestId: string) {
  const owner = inspectClosedRecoveryOwner(record, requestId);
  if (!record || owner.kind !== "owned") throw Error("Saved recovery ownership is not confirmed");
  const result = inspectRecoveryTurnResultEvidence(
    record.id,
    requestId,
    record.recoveryTurnResults,
    record.recoveryHandoffs,
  );
  if (result.kind !== "not_recorded" || result.reason !== "missing_receipt")
    throw Error("Existing or conflicting recovery results cannot be replaced");
  const { startup } = owner,
    native = RecoveryResultClaimSchema.shape.native.safeParse(
      record.persistence?.metadata?.codexRecoveryTurn,
    ),
    stop = NativeGoalRecoveryStopReceiptSchema.safeParse(
      record.persistence?.metadata?.recoveryGoalStopReceipt,
    );
  if (
    record.provider !== "codex" ||
    record.config?.nativeIntegrationPolicy !== "explicit-only" ||
    !native.success ||
    !stop.success ||
    native.data.threadId !== startup.target.nativeSessionId ||
    native.data.turnId !== startup.target.turnId ||
    native.data.requestId !== requestId ||
    (!stoppedRecoveryGoal(record, startup, "completed") &&
      !stoppedRecoveryGoal(record, startup, "paused"))
  )
    throw Error("Exact native recovery identity, stopped goal and closure: not recorded");
  const controlRevision = recoveryControlRevisionOf(record);
  if (!controlRevision) throw Error("Recovery control revision is not recorded");
  return {
    native: native.data,
    expected: stop.data.after,
    controlRevision,
    fence: createHash("sha256")
      .update(JSON.stringify([controlRevision, startup, native.data, stop.data]))
      .digest("hex"),
  };
}

export function assertRecoveryResultClaim(
  record: StoredAgentRecord | null,
  claim: RecoveryResultClaim,
  requireCurrentOwner = true,
): asserts record is StoredAgentRecord {
  if (
    !record ||
    record.lastStatus !== "closed" ||
    record.archivedAt ||
    !isDeepStrictEqual(record.recoveryResultReconciliation, claim) ||
    record.persistence?.metadata?.runtimeCleanupUnconfirmed !== true ||
    record.persistence.metadata.runtimeSessionHandoffUnconfirmed !== true ||
    recoveryGoalSettlementStateDigest(record) !== claim.stateDigest ||
    (requireCurrentOwner && recoveryControlRevisionOf(record) !== claim.controlRevision)
  )
    throw Error("The saved result reconciliation no longer owns this conversation");
}
