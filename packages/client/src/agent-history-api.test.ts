import { expect, test } from "vitest";
import { DaemonClient } from "./daemon-client.js";
import type { DaemonTransport } from "./daemon-client-transport-types.js";
import { createopenKalsApi } from "./index.js";

class HistoryTransport implements DaemonTransport {
  sent: object[] = [];
  receive: (data: unknown, isBinary: boolean) => void = () => {};
  open: () => void = () => {};
  send(data: string | Uint8Array | ArrayBuffer) {
    if (typeof data !== "string") throw new Error("Expected a JSON protocol frame");
    this.sent.push(JSON.parse(data));
  }
  close() {}
  onMessage(handler: (data: unknown, isBinary: boolean) => void) {
    this.receive = handler;
    return () => {
      this.receive = () => {};
    };
  }
  onOpen(handler: () => void) {
    this.open = handler;
    return () => {
      this.open = () => {};
    };
  }
  onClose() {
    return () => {};
  }
  onError() {
    return () => {};
  }
  deliver(message: object) {
    this.receive(JSON.stringify({ type: "session", message }), false);
  }
}

test("borrowed API exposes scoped, cursor-paged history without owning the connection", async () => {
  const transport = new HistoryTransport();
  const daemon = new DaemonClient({
    url: "ws://history.test",
    clientId: "history-sdk-test",
    reconnect: { enabled: false },
    transportFactory: () => transport,
  });
  try {
    const connected = daemon.connect();
    transport.open();
    transport.deliver({
      type: "status",
      payload: { status: "server_info", serverId: "srv_history", hostname: null, version: null },
    });
    await connected;
    const api = createopenKalsApi(daemon);
    expect("connect" in api).toBe(false);
    expect("close" in api).toBe(false);
    expect(typeof api.agents.listHistory).toBe("function");
    const options = {
      requestId: "history-page-two",
      filter: { includeArchived: true, labels: { factory: "factory_one", station: "maker" } },
      page: { limit: 200, cursor: "page-two-cursor" },
    };
    const result = api.agents.listHistory!(options);
    expect(transport.sent.at(-1)).toEqual({
      type: "session",
      message: { type: "fetch_agent_history_request", ...options },
    });
    const payload = {
      requestId: options.requestId,
      entries: [],
      pageInfo: { nextCursor: null, prevCursor: options.page.cursor, hasMore: false },
    };
    transport.deliver({ type: "fetch_agent_history_response", payload });
    await expect(result).resolves.toEqual(payload);
  } finally {
    await daemon.close();
  }
});
