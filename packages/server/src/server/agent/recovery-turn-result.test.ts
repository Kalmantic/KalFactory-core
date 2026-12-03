import { expect, test } from "vitest";
import type {
  AgentRecoveryHandoffReceipt,
  AgentRecoveryTurnResult,
} from "@openkals/protocol/messages";
import {
  appendRecoveryTurnResult,
  inspectRecoveryTurnResultEvidence,
  RECOVERY_TURN_MAX_BYTES,
} from "./recovery-turn-result.js";

function fixture() {
  const startup: AgentRecoveryHandoffReceipt = {
    version: 1,
    agentId: "agent",
    requestId: "target-request",
    scopeKey: "agent:one",
    taskId: "task",
    failureId: "quota-failure",
    cwd: "/tmp/project",
    source: {
      binding: "codex/luna",
      nativeProvider: "codex",
      nativeSessionId: "source-native",
      stopped: true,
    },
    target: {
      binding: "claude/haiku",
      nativeProvider: "claude",
      nativeSessionId: "target-native",
      turnId: "target-turn",
      acknowledged: true,
    },
  };
  const result: AgentRecoveryTurnResult = {
    version: 1,
    agentId: "agent",
    requestId: startup.requestId,
    nativeProvider: "claude",
    nativeSessionId: "target-native",
    turnId: "target-turn",
    outcome: "completed",
    resultText: '{"ok":true}',
    error: null,
  };
  return { startup, result };
}
test.each(["completed", "failed", "canceled"] as const)(
  "seals exact %s results idempotently without changing startup proof",
  (outcome) => {
    const { startup, result } = fixture();
    result.outcome = outcome;
    result.error = outcome === "completed" ? null : "Recorded terminal reason";
    const before = structuredClone(startup),
      rows = appendRecoveryTurnResult(undefined, result, [startup]);
    expect(appendRecoveryTurnResult(rows, result, [startup])).toEqual([result]);
    expect(inspectRecoveryTurnResultEvidence("agent", result.requestId, rows, [startup])).toEqual({
      kind: "recorded",
      receipt: result,
    });
    expect(startup).toEqual(before);
    expect(() =>
      appendRecoveryTurnResult(rows, { ...result, resultText: "Conflicting terminal output" }, [
        startup,
      ]),
    ).toThrow("conflicting");
  },
);
test.each([
  "agent",
  "request",
  "native provider",
  "native session",
  "turn",
  "missing startup",
  "invalid startup",
  "oversized",
  "completed error",
])("refuses %s mismatch without creating a result", (kind) => {
  const { startup, result } = fixture();
  let handoffs: unknown[] = [startup];
  if (kind === "agent") result.agentId = "foreign-agent";
  if (kind === "request") result.requestId = "another-request";
  if (kind === "native provider") result.nativeProvider = "codex";
  if (kind === "native session") result.nativeSessionId = "another-session";
  if (kind === "turn") result.turnId = "another-turn";
  if (kind === "missing startup") handoffs = [];
  if (kind === "invalid startup")
    handoffs = [{ ...startup, target: { ...startup.target, acknowledged: false } }];
  if (kind === "oversized") result.resultText = "x".repeat(RECOVERY_TURN_MAX_BYTES);
  if (kind === "completed error") result.error = "Unresolved error";
  expect(() => appendRecoveryTurnResult(undefined, result, handoffs)).toThrow();
  expect(
    inspectRecoveryTurnResultEvidence("agent", startup.requestId, undefined, handoffs),
  ).toEqual({ kind: "not_recorded", reason: "missing_receipt" });
});
test("corrupt, conflicting and unmatched saved results remain explicit missing evidence", () => {
  const { startup, result } = fixture();
  for (const rows of [
    [{ ...result, turnId: "another-turn" }],
    [result, result],
    [{ futureResult: true }],
    [{ ...result, agentId: "foreign" }],
  ])
    expect(inspectRecoveryTurnResultEvidence("agent", result.requestId, rows, [startup])).toEqual({
      kind: "not_recorded",
      reason: "invalid_receipt",
    });
  expect(inspectRecoveryTurnResultEvidence("agent", result.requestId, [result], [])).toEqual({
    kind: "not_recorded",
    reason: "invalid_receipt",
  });
});
