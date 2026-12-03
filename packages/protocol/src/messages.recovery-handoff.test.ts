import { expect, test } from "vitest";
import {
  AgentRecoveryHandoffEvidenceSchema,
  SessionInboundMessageSchema,
  SessionOutboundMessageSchema,
} from "./messages.js";

test("handoff inspection round-trips correlated missing evidence without inventing success", () => {
  const request = {
    type: "agent.recovery.inspect_handoff.request",
    agentId: "agent-one",
    handoffRequestId: "continued-request",
    requestId: "correlation-one",
  };
  expect(SessionInboundMessageSchema.parse(request)).toEqual(request);
  const response = {
    type: "agent.recovery.inspect_handoff.response",
    payload: {
      agentId: "agent-one",
      requestId: request.requestId,
      result: { kind: "not_recorded", reason: "missing_receipt" },
    },
  };
  expect(SessionOutboundMessageSchema.parse(response)).toEqual(response);
  expect(
    AgentRecoveryHandoffEvidenceSchema.safeParse({ kind: "recorded", receipts: [] }).success,
  ).toBe(false);
  expect(SessionInboundMessageSchema.safeParse({ ...request, handoffRequestId: "" }).success).toBe(
    false,
  );
});
test("historical lifecycle proof cannot substitute unknown shutdown or startup acknowledgements", () => {
  const receipt = {
    version: 1,
    agentId: "a",
    requestId: "r",
    scopeKey: "agent:a",
    taskId: "task",
    failureId: "failure",
    cwd: "/tmp/project",
    source: {
      binding: "claude/haiku",
      nativeProvider: "claude",
      nativeSessionId: "one",
      stopped: true,
    },
    target: {
      binding: "codex/luna",
      nativeProvider: "codex",
      nativeSessionId: "two",
      turnId: "turn-two",
      acknowledged: true,
    },
  };
  expect(
    AgentRecoveryHandoffEvidenceSchema.safeParse({ kind: "recorded", receipts: [receipt] }).success,
  ).toBe(true);
  for (const invalid of [
    { ...receipt, source: { ...receipt.source, stopped: false } },
    { ...receipt, target: { ...receipt.target, acknowledged: false } },
    { ...receipt, target: { ...receipt.target, turnId: undefined } },
  ])
    expect(
      AgentRecoveryHandoffEvidenceSchema.safeParse({ kind: "recorded", receipts: [invalid] })
        .success,
    ).toBe(false);
});

test("terminal inspection round-trips failure and cancellation independently of startup acknowledgement", () => {
  const request = {
    type: "agent.recovery.inspect_result.request",
    agentId: "a",
    handoffRequestId: "r",
    requestId: "correlation",
  };
  expect(SessionInboundMessageSchema.parse(request)).toEqual(request);
  for (const outcome of ["completed", "failed", "canceled"]) {
    const response = {
      type: "agent.recovery.inspect_result.response",
      payload: {
        agentId: "a",
        requestId: "correlation",
        result: {
          kind: "recorded",
          receipt: {
            version: 1,
            agentId: "a",
            requestId: "r",
            nativeProvider: "claude",
            nativeSessionId: "native-one",
            turnId: "turn-one",
            outcome,
            resultText: "Partial work",
            error: outcome === "completed" ? null : "Retained reason",
          },
        },
      },
    };
    expect(SessionOutboundMessageSchema.parse(response)).toEqual(response);
  }
});

test("retained-turn inspection keeps ownership evidence distinct from historical output", () => {
  const request = {
    type: "agent.recovery.inspect_retained_turn.request",
    agentId: "a",
    handoffRequestId: "r",
    requestId: "correlation",
  };
  expect(SessionInboundMessageSchema.parse(request)).toEqual(request);
  const response = {
    type: "agent.recovery.inspect_retained_turn.response",
    payload: {
      agentId: "a",
      requestId: "correlation",
      result: { kind: "not_recorded", reason: "ownership_changed" },
    },
  };
  expect(SessionOutboundMessageSchema.parse(response)).toEqual(response);
});

test("paused-goal inspection and completion use separate correlated RPCs", () => {
  const identity = { agentId: "a", handoffRequestId: "r", requestId: "correlation" };
  const inspect = { type: "agent.recovery.inspect_goal_settlement.request", ...identity };
  const complete = {
    type: "agent.recovery.complete_goal.request",
    ...identity,
    fence: "a".repeat(64),
  };
  expect(SessionInboundMessageSchema.parse(inspect)).toEqual(inspect);
  expect(SessionInboundMessageSchema.parse(complete)).toEqual(complete);
  expect(SessionInboundMessageSchema.safeParse({ ...complete, fence: "unknown" }).success).toBe(
    false,
  );
  for (const type of [
    "agent.recovery.inspect_goal_settlement.response",
    "agent.recovery.complete_goal.response",
  ]) {
    const response = {
      type,
      payload: {
        agentId: "a",
        requestId: "correlation",
        result: { kind: "not_recorded", reason: "runtime_unconfirmed" },
      },
    };
    expect(SessionOutboundMessageSchema.parse(response)).toEqual(response);
  }
});

test("native-result reconciliation is a separate correlated execution request", () => {
  const request = {
    type: "agent.recovery.result.reconcile.request",
    agentId: "agent",
    handoffRequestId: "handoff",
    requestId: "correlation",
  };
  expect(SessionInboundMessageSchema.parse(request)).toEqual(request);
  const response = {
    type: "agent.recovery.result.reconcile.response",
    payload: {
      agentId: request.agentId,
      requestId: request.requestId,
      result: { kind: "not_recorded", reason: "ownership_changed" },
    },
  };
  expect(SessionOutboundMessageSchema.parse(response)).toEqual(response);
});
