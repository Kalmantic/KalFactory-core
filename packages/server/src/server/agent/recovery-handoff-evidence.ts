import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  AgentRecoveryHandoffReceiptSchema,
  type AgentRecoveryHandoffReceipt,
  type AgentRecoveryHandoffEvidence,
} from "@openkals/protocol/messages";
import type { AgentPersistenceHandle, FactoryRecoveryStopInput } from "./agent-sdk-types.js";
import type { AgentSessionHandoffInput, ManagedAgent } from "./agent-manager.js";
import type { QuotaRecoveryGrant } from "./quota-recovery.js";
import { requiresExplicitNativeIntegrations } from "./native-integration-policy.js";

function generation(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed))
    throw Error("Recovery generation is not recorded");
  return parsed;
}
function capturedRunOwner(
  input: AgentSessionHandoffInput,
  source: ManagedAgent,
): AgentRecoveryHandoffReceipt["owner"] {
  if (!input.runOwner) return undefined;
  const { pluginId, ownerId } = input.runOwner;
  return source.labels["openkals.recovery.scope"] === "factory"
    ? {
        kind: "factory",
        pluginId,
        ownerId,
        factoryId: source.labels["openkals.factory.id"]!,
        stationId: source.labels["openkals.factory.station"]!,
      }
    : { kind: "coworker", pluginId, ownerId };
}
export function captureRecoveryHandoffReceipt(input: {
  request: AgentSessionHandoffInput;
  source: ManagedAgent;
  target: AgentPersistenceHandle;
  turnId: string;
  grant: QuotaRecoveryGrant;
  control?: FactoryRecoveryStopInput;
}): AgentRecoveryHandoffReceipt | undefined {
  const { request, source, target, turnId, grant, control } = input;
  if (!request.recoveryIdentity) return undefined;
  const sourceHandle = source.persistence;
  if (!sourceHandle) throw Error("Recovery source native identity is not recorded");
  const sourceGeneration = generation(source.labels["openkals.factory.generation"]);
  const targetGeneration = generation(request.recoveryLabels?.["openkals.factory.generation"]);
  const capturedOwner = capturedRunOwner(request, source),
    plan = request.recoveryGoal?.();
  return AgentRecoveryHandoffReceiptSchema.parse({
    version: 1,
    agentId: source.id,
    requestId: grant.requestId,
    scopeKey: request.recoveryIdentity.scopeKey,
    taskId: request.recoveryIdentity.taskId,
    failureId: request.recoveryIdentity.failureId,
    cwd: source.cwd,
    ...(source.workspaceId ? { workspaceId: source.workspaceId } : {}),
    ...(capturedOwner ? { owner: capturedOwner } : {}),
    source: {
      binding: request.recoveryIdentity.sourceBinding,
      nativeProvider: sourceHandle.provider,
      nativeSessionId: sourceHandle.sessionId,
      stopped: true,
      ...(request.recoveryIdentity.sourceRequestId
        ? { requestId: request.recoveryIdentity.sourceRequestId }
        : {}),
      ...(source.lastSettledTurn ? { turnId: source.lastSettledTurn.turnId } : {}),
      ...(sourceGeneration !== undefined ? { generation: sourceGeneration } : {}),
      ...(requiresExplicitNativeIntegrations(source.config)
        ? { nativeIntegrationPolicy: "explicit-only" }
        : {}),
      ...(control
        ? {
            factoryGoal: {
              goalId: control.goalId,
              generation: control.generation,
              pausedRevision: control.expectedRevision + 1,
              pauseCommandId: control.commandId,
            },
          }
        : {}),
    },
    target: {
      binding: `${request.target.provider}/${request.target.model}`,
      nativeProvider: target.provider,
      nativeSessionId: target.sessionId,
      turnId,
      acknowledged: true,
      ...(targetGeneration !== undefined ? { generation: targetGeneration } : {}),
      ...(request.recoveryLabels?.["openkals.factory.class"]
        ? { independenceClass: request.recoveryLabels["openkals.factory.class"] }
        : {}),
      ...(request.target.nativeIntegrationPolicy
        ? { nativeIntegrationPolicy: request.target.nativeIntegrationPolicy }
        : {}),
    },
    ...(plan
      ? {
          goal: {
            id: plan.id,
            revision: plan.revision,
            objectiveDigest: createHash("sha256").update(plan.objective).digest("hex"),
            tokenBudget: plan.tokenBudget,
            tokensUsed: plan.tokensUsed,
            timeUsedSeconds: plan.timeUsedSeconds,
            nativeTokenBudget: plan.nativeTokenBudget,
          },
        }
      : {}),
    ...(grant.remaining ? { remaining: grant.remaining } : {}),
  });
}

function validReceipt(receipt: AgentRecoveryHandoffReceipt): boolean {
  const { goal, owner, source, target } = receipt;
  if (
    source.nativeProvider === target.nativeProvider &&
    source.nativeSessionId === target.nativeSessionId
  )
    return false;
  if (
    source.nativeIntegrationPolicy &&
    target.nativeIntegrationPolicy !== source.nativeIntegrationPolicy
  )
    return false;
  if (
    owner?.kind === "factory" &&
    (source.generation === undefined || target.generation !== source.generation + 1)
  )
    return false;
  return (
    !goal ||
    (goal.tokenBudget === null
      ? goal.nativeTokenBudget === null
      : goal.tokensUsed < goal.tokenBudget &&
        goal.nativeTokenBudget === goal.tokenBudget - goal.tokensUsed)
  );
}
function retainedAdmission(
  previous: AgentRecoveryHandoffReceipt,
  next: AgentRecoveryHandoffReceipt,
): boolean {
  if (!previous.remaining || !next.remaining) return previous.remaining === next.remaining;
  if (previous.remaining.deadlineAt !== next.remaining.deadlineAt) return false;
  for (const key of ["tokens", "spendMicros", "attempts"] as const) {
    const before = previous.remaining[key],
      after = next.remaining[key];
    if (
      before !== null &&
      (after === null || after > before || (key === "attempts" && after === before))
    )
      return false;
  }
  return true;
}
function follows(
  previous: AgentRecoveryHandoffReceipt,
  next: AgentRecoveryHandoffReceipt,
): boolean {
  if (
    next.source.binding !== previous.target.binding ||
    next.source.nativeProvider !== previous.target.nativeProvider ||
    next.source.nativeSessionId !== previous.target.nativeSessionId
  )
    return false;
  if (
    previous.target.generation !== undefined &&
    next.source.generation !== previous.target.generation
  )
    return false;
  if (
    previous.target.nativeIntegrationPolicy &&
    next.source.nativeIntegrationPolicy !== previous.target.nativeIntegrationPolicy
  )
    return false;
  if (!retainedAdmission(previous, next)) return false;
  if (!previous.goal || !next.goal) return previous.goal === next.goal;
  return (
    previous.goal.id === next.goal.id &&
    previous.goal.revision === next.goal.revision &&
    previous.goal.objectiveDigest === next.goal.objectiveDigest &&
    previous.goal.tokenBudget === next.goal.tokenBudget &&
    previous.goal.tokensUsed <= next.goal.tokensUsed &&
    previous.goal.timeUsedSeconds <= next.goal.timeUsedSeconds
  );
}
/** Read-only historical proof. Never infer permission to start or resume from this result. */
export function inspectRecoveryHandoffEvidence(
  agentId: string,
  requestId: string,
  raw: readonly unknown[] | undefined,
): AgentRecoveryHandoffEvidence {
  const receipts: AgentRecoveryHandoffReceipt[] = [];
  for (const item of raw ?? []) {
    const parsed = AgentRecoveryHandoffReceiptSchema.safeParse(item);
    if (!parsed.success || parsed.data.agentId !== agentId || !validReceipt(parsed.data))
      return { kind: "not_recorded", reason: "invalid_chain" };
    receipts.push(parsed.data);
  }
  if (new Set(receipts.map((r) => r.requestId)).size !== receipts.length)
    return { kind: "not_recorded", reason: "invalid_chain" };
  const first = receipts.find((r) => r.requestId === requestId);
  if (!first) return { kind: "not_recorded", reason: "missing_receipt" };
  const chain = [first];
  while (chain.length <= 256) {
    const current = chain.at(-1)!;
    const successors = receipts.filter(
      (r) =>
        r.scopeKey === first.scopeKey &&
        r.taskId === first.taskId &&
        isDeepStrictEqual(r.owner, first.owner) &&
        r.source.nativeProvider === current.target.nativeProvider &&
        r.source.nativeSessionId === current.target.nativeSessionId,
    );
    if (!successors.length) return { kind: "recorded", receipts: chain };
    if (
      successors.length !== 1 ||
      chain.includes(successors[0]!) ||
      !follows(current, successors[0]!)
    )
      break;
    chain.push(successors[0]!);
  }
  return { kind: "not_recorded", reason: "invalid_chain" };
}
