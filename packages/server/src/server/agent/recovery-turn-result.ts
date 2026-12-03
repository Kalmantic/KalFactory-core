import { isDeepStrictEqual } from "node:util";
import {
  AgentRecoveryTurnResultSchema,
  type AgentRecoveryTurnResult,
  type AgentRecoveryTurnResultEvidence,
  type AgentRecoveryHandoffReceipt,
} from "@openkals/protocol/messages";
import { inspectRecoveryHandoffEvidence } from "./recovery-handoff-evidence.js";

export const RECOVERY_TURN_MAX_BYTES = 1024 * 1024;
const RECOVERY_RESULTS_MAX_BYTES = 8 * 1024 * 1024;

function matchesStartup(
  result: AgentRecoveryTurnResult,
  startup: AgentRecoveryHandoffReceipt,
): boolean {
  return (
    result.agentId === startup.agentId &&
    result.requestId === startup.requestId &&
    result.nativeProvider === startup.target.nativeProvider &&
    result.nativeSessionId === startup.target.nativeSessionId &&
    result.turnId === startup.target.turnId
  );
}
function validResult(result: AgentRecoveryTurnResult): boolean {
  return (
    Buffer.byteLength(JSON.stringify(result)) <= RECOVERY_TURN_MAX_BYTES &&
    (result.outcome !== "completed" || result.error === null)
  );
}
export function retainedRecoveryResults(
  raw: readonly unknown[] | undefined,
): AgentRecoveryTurnResult[] {
  const results = (raw ?? []).map((row) => AgentRecoveryTurnResultSchema.parse(row));
  if (
    results.some((row) => !validResult(row)) ||
    new Set(results.map((row) => row.requestId)).size !== results.length ||
    Buffer.byteLength(JSON.stringify(results)) > RECOVERY_RESULTS_MAX_BYTES
  )
    throw Error("Recovery turn results are unavailable or exceed the retained evidence limit");
  return results;
}
/** Store-owned compare and append. A terminal result never clears a lifecycle fence. */
export function appendRecoveryTurnResult(
  raw: readonly unknown[] | undefined,
  result: AgentRecoveryTurnResult,
  handoffs: readonly unknown[] | undefined,
): AgentRecoveryTurnResult[] {
  const parsed = AgentRecoveryTurnResultSchema.parse(result),
    startup = inspectRecoveryHandoffEvidence(result.agentId, result.requestId, handoffs);
  if (
    !validResult(parsed) ||
    startup.kind !== "recorded" ||
    !matchesStartup(parsed, startup.receipts[0]!)
  )
    throw Error("Recovery turn result does not match its sealed startup acknowledgement");
  const results = retainedRecoveryResults(raw),
    same = results.find((row) => row.requestId === parsed.requestId);
  if (same && !isDeepStrictEqual(same, parsed))
    throw Error("A conflicting recovery turn result was refused");
  return retainedRecoveryResults(same ? results : [...results, parsed]);
}
export function inspectRecoveryTurnResultEvidence(
  agentId: string,
  requestId: string,
  raw: readonly unknown[] | undefined,
  handoffs: readonly unknown[] | undefined,
): AgentRecoveryTurnResultEvidence {
  try {
    const results = retainedRecoveryResults(raw);
    if (results.some((row) => row.agentId !== agentId)) throw Error("Foreign recovery result");
    const receipt = results.find((row) => row.requestId === requestId);
    if (!receipt) return { kind: "not_recorded", reason: "missing_receipt" };
    const startup = inspectRecoveryHandoffEvidence(agentId, requestId, handoffs);
    if (startup.kind !== "recorded" || !matchesStartup(receipt, startup.receipts[0]!))
      throw Error("Unmatched recovery result");
    return { kind: "recorded", receipt };
  } catch {
    return { kind: "not_recorded", reason: "invalid_receipt" };
  }
}
