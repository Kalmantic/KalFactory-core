import { expect, test } from "vitest";
import type { AgentRecoveryHandoffReceipt } from "@openkals/protocol/messages";
import { inspectRecoveryHandoffEvidence } from "./recovery-handoff-evidence.js";

function receipt(): AgentRecoveryHandoffReceipt {
  return {
    version: 1,
    agentId: "agent-one",
    requestId: "continued-one",
    scopeKey: "factory:factory-one:station-one",
    taskId: "captured-task",
    failureId: "quota-one",
    cwd: "/tmp/retained",
    workspaceId: "workspace-one",
    owner: {
      kind: "factory",
      pluginId: "software-factory",
      ownerId: "station-owner",
      factoryId: "factory-one",
      stationId: "station-one",
    },
    source: {
      binding: "pi/minimax/flash",
      nativeProvider: "pi",
      nativeSessionId: "native-one",
      requestId: "task-request",
      turnId: "failed-turn",
      generation: 1,
      stopped: true,
      nativeIntegrationPolicy: "explicit-only",
      factoryGoal: {
        goalId: "pi-goal",
        generation: 1,
        pausedRevision: 1,
        pauseCommandId: "pause-one",
      },
    },
    target: {
      binding: "codex/gpt-6-luna",
      nativeProvider: "codex",
      nativeSessionId: "native-two",
      turnId: "continued-turn-one",
      generation: 2,
      acknowledged: true,
      nativeIntegrationPolicy: "explicit-only",
    },
    goal: {
      id: "canonical-goal",
      revision: "intent-one",
      objectiveDigest: "a".repeat(64),
      tokenBudget: 1000,
      tokensUsed: 123,
      timeUsedSeconds: 1,
      nativeTokenBudget: 877,
    },
    remaining: { tokens: 877, spendMicros: null, attempts: 3, deadlineAt: 10000 },
  };
}
function successor(previous: AgentRecoveryHandoffReceipt): AgentRecoveryHandoffReceipt {
  return {
    ...structuredClone(previous),
    requestId: "continued-two",
    failureId: "quota-two",
    source: {
      binding: previous.target.binding,
      nativeProvider: previous.target.nativeProvider,
      nativeSessionId: previous.target.nativeSessionId,
      requestId: previous.requestId,
      turnId: previous.target.turnId,
      generation: 2,
      stopped: true,
      nativeIntegrationPolicy: "explicit-only",
    },
    target: {
      ...previous.target,
      binding: "claude/haiku",
      nativeProvider: "claude",
      nativeSessionId: "native-three",
      generation: 3,
      turnId: "continued-turn-two",
    },
    goal: { ...previous.goal!, tokensUsed: 200, timeUsedSeconds: 2, nativeTokenBudget: 800 },
    remaining: { tokens: 800, spendMicros: null, attempts: 2, deadlineAt: 10000 },
  };
}
test("sealed successor chains retain native identity, goal, usage and admission history", () => {
  const first = receipt(),
    next = successor(first),
    raw = [first, next],
    before = structuredClone(raw);
  expect(inspectRecoveryHandoffEvidence("agent-one", first.requestId, raw)).toEqual({
    kind: "recorded",
    receipts: raw,
  });
  expect(raw).toEqual(before);
});
test("older or missing evidence stays not recorded", () => {
  expect(inspectRecoveryHandoffEvidence("agent-one", "missing", undefined)).toEqual({
    kind: "not_recorded",
    reason: "missing_receipt",
  });
});
test.each([
  "duplicate request",
  "foreign agent",
  "ambiguous successor",
  "changed goal",
  "backwards usage",
  "expanded integrations",
  "wrong generation",
  "invalid remaining budget",
  "reset deadline",
  "reset attempts",
])("refuses %s without inventing an alternate chain", (kind) => {
  const first = receipt(),
    next = successor(first);
  const raw: unknown[] = [first, next];
  if (kind === "duplicate request") next.requestId = first.requestId;
  if (kind === "foreign agent") next.agentId = "another-agent";
  if (kind === "ambiguous successor") raw.push({ ...next, requestId: "another-continuation" });
  if (kind === "changed goal") next.goal!.objectiveDigest = "b".repeat(64);
  if (kind === "backwards usage") {
    next.goal!.tokensUsed = 10;
    next.goal!.nativeTokenBudget = 990;
  }
  if (kind === "expanded integrations") next.target.nativeIntegrationPolicy = undefined;
  if (kind === "wrong generation") next.source.generation = 1;
  if (kind === "invalid remaining budget") next.goal!.nativeTokenBudget = 1000;
  if (kind === "reset deadline") next.remaining!.deadlineAt = 20000;
  if (kind === "reset attempts") next.remaining!.attempts = 3;
  expect(inspectRecoveryHandoffEvidence("agent-one", first.requestId, raw)).toEqual({
    kind: "not_recorded",
    reason: "invalid_chain",
  });
});
