import { z } from "zod";
import {
  FACTORY_CODEX_GOAL_COMMAND,
  FactoryCodexGoalCommandSchema,
} from "./providers/codex/factory-goal-control.js";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type {
  AgentRecoveryGoalSettlementEvidence,
  AgentRecoveryRetainedTurnEvidence,
  AgentRecoveryHandoffReceipt,
} from "@openkals/protocol/messages";
import type { StoredAgentRecord } from "./agent-storage.js";
import { inspectRecoveryHandoffEvidence } from "./recovery-handoff-evidence.js";
import { inspectRecoveryTurnResultEvidence } from "./recovery-turn-result.js";
import {
  NativeGoalRecoveryLineageSchema,
  NativeGoalRecoveryStopReceiptSchema,
  withNativeGoalLineage,
} from "./native-goal-recovery.js";

export const RecoveryOwnerSchema = z
  .object({
    requestId: z.string().min(1),
    revision: z.string().min(1),
    stopped: z.literal(true).optional(),
  })
  .strict();
export function recoveryControlRevisionOf(record: StoredAgentRecord | null): string | undefined {
  const value = record?.recoveryControlRevision;
  if (value === undefined) return "initial";
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
export const RecoveryResultTimesSchema = z.array(
  z
    .object({
      requestId: z.string().min(1),
      observedAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    })
    .strict(),
);
function resultObservedAt(record: StoredAgentRecord, requestId: string): number | undefined {
  const parsed = RecoveryResultTimesSchema.safeParse(record.recoveryResultTimes);
  if (
    !parsed.success ||
    new Set(parsed.data.map((row) => row.requestId)).size !== parsed.data.length
  )
    return undefined;
  return parsed.data.find((row) => row.requestId === requestId)?.observedAt;
}
type Goal = Extract<AgentRecoveryRetainedTurnEvidence, { kind: "retained" }>["goal"];
type StoppedGoal = Goal | (Omit<Extract<Goal, { kind: "completed" }>, "kind"> & { kind: "paused" });
type NativeGoal = Extract<
  import("./agent-sdk-types.js").AgentRecoveryGoalObservation,
  { kind: "recorded" }
>["goal"];
function sameStoppedGoal(
  before: NativeGoal,
  after: NativeGoal,
  nativeSessionId: string,
  status: "paused" | "completed",
): boolean {
  return (
    (status === "completed"
      ? before.status === "completed"
      : ["active", "usage_limited"].includes(before.status)) &&
    after.status === status &&
    after.sessionId === nativeSessionId &&
    before.sessionId === after.sessionId &&
    before.objective === after.objective &&
    before.createdAt === after.createdAt &&
    before.updatedAt <= after.updatedAt &&
    before.tokenBudget === after.tokenBudget &&
    before.tokensUsed <= after.tokensUsed &&
    before.timeUsedSeconds <= after.timeUsedSeconds
  );
}
function matchesCurrentOwner(
  record: StoredAgentRecord,
  startup: AgentRecoveryHandoffReceipt,
  owner: z.infer<typeof RecoveryOwnerSchema>,
): boolean {
  return (
    owner.requestId === startup.requestId &&
    owner.revision === recoveryControlRevisionOf(record) &&
    !record.archivedAt &&
    record.provider === startup.target.nativeProvider &&
    `${record.provider}/${record.config?.model}` === startup.target.binding &&
    record.cwd === startup.cwd &&
    record.workspaceId === startup.workspaceId &&
    record.persistence?.provider === startup.target.nativeProvider &&
    record.persistence?.sessionId === startup.target.nativeSessionId
  );
}
function runtimeStopped(
  record: StoredAgentRecord,
  owner: z.infer<typeof RecoveryOwnerSchema>,
): boolean {
  const metadata = record.persistence?.metadata ?? {};
  return Boolean(
    owner.stopped &&
    record.lastStatus === "closed" &&
    !metadata.runtimeCleanupUnconfirmed &&
    !metadata.runtimeSessionHandoffUnconfirmed &&
    !metadata.factoryNativeGoalUnsettled,
  );
}
export function stoppedRecoveryGoal(
  record: StoredAgentRecord,
  startup: AgentRecoveryHandoffReceipt,
  status: "paused" | "completed",
): StoppedGoal | null {
  const metadata = record.persistence?.metadata ?? {};
  if (!startup.goal)
    return status === "completed" &&
      metadata.nativeGoalRecovery === undefined &&
      metadata.codexRecoveryGoal?.kind !== "recorded"
      ? { kind: "none" }
      : null;
  const lineage = NativeGoalRecoveryLineageSchema.safeParse(metadata.nativeGoalRecovery),
    stop = NativeGoalRecoveryStopReceiptSchema.safeParse(metadata.recoveryGoalStopReceipt);
  if (
    !lineage.success ||
    !stop.success ||
    startup.target.nativeProvider !== "codex" ||
    stop.data.before.kind !== "recorded" ||
    stop.data.after.kind !== "recorded"
  )
    return null;
  const { plan } = lineage.data,
    expected = startup.goal,
    before = stop.data.before.goal,
    after = stop.data.after.goal;
  if (
    !sameStoppedGoal(before, after, startup.target.nativeSessionId, status) ||
    !isDeepStrictEqual(metadata.codexRecoveryGoal, stop.data.after)
  )
    return null;
  const captured = {
    id: plan.id,
    revision: plan.revision,
    objectiveDigest: createHash("sha256").update(plan.objective).digest("hex"),
    tokenBudget: plan.tokenBudget,
    tokensUsed: plan.tokensUsed,
    timeUsedSeconds: plan.timeUsedSeconds,
    nativeTokenBudget: plan.nativeTokenBudget,
  };
  if (!isDeepStrictEqual(captured, expected)) return null;
  const observed = withNativeGoalLineage(
    { ...stop.data.after, revision: stop.data.revisionBefore },
    lineage.data,
  );
  if (observed.kind !== "recorded" || !observed.canonical) return null;
  if (
    observed.canonical.tokenBudget !== null &&
    observed.canonical.tokensUsed > observed.canonical.tokenBudget
  )
    return null;
  return {
    kind: status,
    id: observed.canonical.id,
    revision: observed.canonical.revision,
    objectiveDigest: expected.objectiveDigest,
    tokenBudget: observed.canonical.tokenBudget,
    tokensUsed: observed.canonical.tokensUsed,
    timeUsedSeconds: observed.canonical.timeUsedSeconds,
  };
}
export function inspectClosedRecoveryOwner(record: StoredAgentRecord | null, requestId: string) {
  if (!record) return { kind: "not_recorded" as const, reason: "missing_receipt" as const };
  const chain = inspectRecoveryHandoffEvidence(record.id, requestId, record.recoveryHandoffs);
  if (chain.kind !== "recorded")
    return { kind: "not_recorded" as const, reason: "invalid_receipt" as const };
  const startup = chain.receipts[0]!;
  if (chain.receipts.length !== 1)
    return { kind: "not_recorded" as const, reason: "ownership_changed" as const };
  const parsedOwner = RecoveryOwnerSchema.safeParse(record.recoveryOwner);
  const owner = parsedOwner.success ? parsedOwner.data : null;
  if (!owner) return { kind: "not_recorded" as const, reason: "owner_not_recorded" as const };
  if (!matchesCurrentOwner(record, startup, owner))
    return { kind: "not_recorded" as const, reason: "ownership_changed" as const };
  if (!runtimeStopped(record, owner))
    return { kind: "not_recorded" as const, reason: "runtime_unconfirmed" as const };
  return { kind: "owned" as const, startup };
}
/** Establishes closed ownership only; goal state is checked separately. */
function inspectStoppedRecoveryTurn(record: StoredAgentRecord | null, requestId: string) {
  if (!record) return { kind: "not_recorded" as const, reason: "missing_receipt" as const };
  const result = inspectRecoveryTurnResultEvidence(
    record.id,
    requestId,
    record.recoveryTurnResults,
    record.recoveryHandoffs,
  );
  if (result.kind !== "recorded") return result;
  if (result.receipt.outcome !== "completed")
    return { kind: "not_recorded" as const, reason: "result_not_completed" as const };
  const owner = inspectClosedRecoveryOwner(record, requestId);
  if (owner.kind !== "owned") return owner;
  const observedAt = resultObservedAt(record, requestId);
  if (observedAt === undefined)
    return { kind: "not_recorded" as const, reason: "owner_not_recorded" as const };
  return { ...owner, receipt: result.receipt, observedAt };
}
function retainedFields(
  owned: Extract<ReturnType<typeof inspectStoppedRecoveryTurn>, { kind: "owned" }>,
) {
  const { startup } = owned;
  return {
    receipt: owned.receipt,
    observedAt: owned.observedAt,
    binding: startup.target.binding,
    ...(startup.target.generation !== undefined ? { generation: startup.target.generation } : {}),
    ...(startup.target.independenceClass
      ? { independenceClass: startup.target.independenceClass }
      : {}),
    cwd: startup.cwd,
    ...(startup.workspaceId ? { workspaceId: startup.workspaceId } : {}),
  };
}
/** Fresh persisted ownership, not merely historical output. Never starts a provider. */
export function inspectRetainedRecoveryTurn(
  record: StoredAgentRecord | null,
  requestId: string,
): AgentRecoveryRetainedTurnEvidence {
  const owned = inspectStoppedRecoveryTurn(record, requestId);
  if (owned.kind !== "owned") return owned;
  const goal = stoppedRecoveryGoal(record!, owned.startup, "completed");
  if (!goal || goal.kind === "paused")
    return { kind: "not_recorded", reason: "goal_not_completed" };
  return { kind: "retained", ...retainedFields(owned), goal };
}
/** A candidate authorizes no native control; the mutation must claim this exact fence. */
export function inspectRecoveryGoalSettlement(
  record: StoredAgentRecord | null,
  requestId: string,
): AgentRecoveryGoalSettlementEvidence {
  const owned = inspectStoppedRecoveryTurn(record, requestId);
  if (owned.kind !== "owned") return owned;
  const goal = stoppedRecoveryGoal(record!, owned.startup, "paused");
  if (!goal || goal.kind !== "paused")
    return { kind: "not_recorded", reason: "goal_not_completed" };
  const fence = createHash("sha256")
    .update(
      JSON.stringify([
        record!.recoveryControlRevision,
        owned.receipt,
        owned.observedAt,
        goal,
        record!.persistence?.metadata?.recoveryGoalStopReceipt,
      ]),
    )
    .digest("hex");
  return { kind: "settlement_pending", fence, ...retainedFields(owned), goal };
}

export function isRetainedGoalCompletion(
  record: StoredAgentRecord | null,
  prompt: unknown,
): boolean {
  const owner = RecoveryOwnerSchema.safeParse(record?.recoveryOwner);
  if (
    !record ||
    !owner.success ||
    typeof prompt !== "string" ||
    !prompt.startsWith(FACTORY_CODEX_GOAL_COMMAND)
  )
    return false;
  try {
    const command = FactoryCodexGoalCommandSchema.parse(
        JSON.parse(prompt.slice(FACTORY_CODEX_GOAL_COMMAND.length)),
      ),
      proof = inspectRecoveryHandoffEvidence(
        record.id,
        owner.data.requestId,
        record.recoveryHandoffs,
      );
    return (
      command.operation === "complete" &&
      command.goalId === owner.data.requestId &&
      owner.data.revision === recoveryControlRevisionOf(record) &&
      proof.kind === "recorded" &&
      proof.receipts.length === 1 &&
      proof.receipts[0]!.goal?.objectiveDigest ===
        createHash("sha256").update(command.objective).digest("hex")
    );
  } catch {
    return false;
  }
}
