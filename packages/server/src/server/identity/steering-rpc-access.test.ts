import { expect, test } from "vitest";
import { SessionInboundMessageSchema } from "@openkals/protocol/messages";
import { isReadOnlySessionRpc } from "./steering-rpc-access.js";

test("viewers cannot retire a worker through the new recovery RPC", () => {
  const message = SessionInboundMessageSchema.parse({
    type: "agent.runtime.retire.request",
    agentId: "agent-owned-work",
    expectedMessageId: "request-owned-work",
    expectedProvider: "codex",
    expectedModel: "gpt-6-luna",
    requestId: "request-retirement",
  });
  expect(isReadOnlySessionRpc(message)).toBe(false);
});

test("viewers may inspect a paused goal candidate but cannot complete its native goal", () => {
  const identity = { agentId: "agent", handoffRequestId: "request", requestId: "correlation" };
  expect(
    isReadOnlySessionRpc(
      SessionInboundMessageSchema.parse({
        type: "agent.recovery.inspect_goal_settlement.request",
        ...identity,
      }),
    ),
  ).toBe(true);
  expect(
    isReadOnlySessionRpc(
      SessionInboundMessageSchema.parse({
        type: "agent.recovery.complete_goal.request",
        ...identity,
        fence: "a".repeat(64),
      }),
    ),
  ).toBe(false);
});

test("native result reconciliation requires steering even though historical inspection is read-only", () => {
  expect(
    isReadOnlySessionRpc(
      SessionInboundMessageSchema.parse({
        type: "agent.recovery.result.reconcile.request",
        agentId: "agent",
        handoffRequestId: "handoff",
        requestId: "correlation",
      }),
    ),
  ).toBe(false);
});
