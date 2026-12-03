import { beforeEach, expect, test, vi } from "vitest";
const f = vi.hoisted(() => ({
  dispatch: vi.fn(async () => undefined),
  queue: vi.fn(),
  rpc: vi.fn(),
  agent: {
    status: "idle",
    activeTurn: null,
    pendingPermissions: [],
    workspaceId: "wks",
    labels: {} as Record<string, string>,
  },
}));
vi.mock("@/composer/actions", () => ({
  dispatchComposerAgentMessage: f.dispatch,
  queueComposerMessage: f.queue,
}));
vi.mock("@/composer/submission/writer", () => ({ createMessageSubmissionWriter: () => ({}) }));
vi.mock("@/i18n/i18next", () => ({ i18n: { t: (key: string) => key } }));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: {
    getState: () => ({
      sessions: {
        srv: { client: { invokePluginRpc: f.rpc }, agents: new Map([["coworker", f.agent]]) },
      },
      setQueuedMessages: vi.fn(),
    }),
  },
}));
import { sendPairText } from "./send";
beforeEach(() => {
  vi.clearAllMocks();
  f.agent.status = "idle";
  f.agent.labels = {};
  f.rpc.mockResolvedValue({ ok: true, run: { agentId: "coworker", workspaceId: "wks" } });
});
const send = () =>
  sendPairText({ serverId: "srv", toAgentId: "coworker", text: "Review this plan" });
test("paired coworker messages confirm continuation before resuming the existing agent", async () => {
  f.agent.labels = { "openkals.coworker.run-id": "run" };
  expect(await send()).toBe("sent");
  expect(f.rpc).toHaveBeenCalledWith("software-factory", "factory.coworkers.runs.continue", {
    runId: "run",
    documents: [],
  });
  expect(f.rpc.mock.invocationCallOrder[0]).toBeLessThan(f.dispatch.mock.invocationCallOrder[0]!);
});
test("unconfirmed coworker ownership never dispatches or queues a message", async () => {
  f.agent.labels = { "openkals.coworker.run-id": "run" };
  f.rpc.mockResolvedValue({ ok: true, run: { agentId: "someone-else", workspaceId: "wks" } });
  await expect(send()).rejects.toThrow("could not be confirmed");
  expect(f.dispatch).not.toHaveBeenCalled();
  expect(f.queue).not.toHaveBeenCalled();
});
test("busy partners are queued and ordinary agents need no coworker RPC", async () => {
  f.agent.status = "running";
  expect(await send()).toBe("queued");
  expect(f.queue).toHaveBeenCalledOnce();
  expect(f.dispatch).not.toHaveBeenCalled();
  expect(f.rpc).not.toHaveBeenCalled();
});

test("a coworker that becomes busy during continuation is queued without interruption", async () => {
  f.agent.labels = { "openkals.coworker.run-id": "run" };
  f.rpc.mockImplementation(async () => {
    f.agent.status = "running";
    return { ok: true, run: { agentId: "coworker", workspaceId: "wks" } };
  });
  expect(await send()).toBe("queued");
  expect(f.queue).toHaveBeenCalledOnce();
  expect(f.dispatch).not.toHaveBeenCalled();
});
