import { expect, test, vi } from "vitest";
import { DaemonClient } from "./daemon-client";

test("an older or unconfirmed host capability refuses inspection before sending any request", async () => {
  const send = vi.fn(() => {
    throw Error("Inspection must refuse before opening a transport");
  });
  const client = new DaemonClient({
    url: "ws://127.0.0.1:1/ws",
    clientId: "recovery_inspect_test",
    transportFactory: send,
  });
  await expect(
    client.inspectRecoveryHandoff({ agentId: "agent-one", handoffRequestId: "request-one" }),
  ).rejects.toMatchObject({ code: "host_update_required" });
  await expect(
    client.inspectRecoveryTurnResult({ agentId: "agent-one", handoffRequestId: "request-one" }),
  ).rejects.toMatchObject({ code: "host_update_required" });
  await expect(
    client.inspectRetainedRecoveryTurn({ agentId: "agent-one", handoffRequestId: "request-one" }),
  ).rejects.toMatchObject({ code: "host_update_required" });
  await expect(
    client.inspectRecoveryGoalSettlement({ agentId: "agent-one", handoffRequestId: "request-one" }),
  ).rejects.toMatchObject({ code: "host_update_required" });
  await expect(
    client.reconcileRecoveryResult({ agentId: "agent-one", handoffRequestId: "request-one" }),
  ).rejects.toMatchObject({ code: "host_update_required" });
  await expect(
    client.completeRecoveryGoal({
      agentId: "agent-one",
      handoffRequestId: "request-one",
      fence: "a".repeat(64),
    }),
  ).rejects.toMatchObject({ code: "host_update_required" });
  expect(send).not.toHaveBeenCalled();
});
