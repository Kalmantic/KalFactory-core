import { afterEach, expect, test, vi } from "vitest";
import {
  DaemonClient,
  PeopleRequestError,
  REMOVED_BY_HOST_REASON,
  type DaemonTransport,
} from "./daemon-client";

function createTransportPair() {
  let opened = 0;
  const sent: string[] = [];
  let onMessage: (data: unknown) => void = () => {};
  let onOpen: () => void = () => {};
  let onClose: (event?: unknown) => void = () => {};
  const factory = (): DaemonTransport => {
    opened += 1;
    return {
      send: (data) => {
        if (typeof data === "string") sent.push(data);
      },
      close: () => {},
      onMessage: (handler) => {
        onMessage = handler;
        return () => {};
      },
      onOpen: (handler) => {
        onOpen = handler;
        return () => {};
      },
      onClose: (handler) => {
        onClose = handler;
        return () => {};
      },
      onError: () => () => {},
    };
  };
  return {
    factory,
    sent,
    opened: () => opened,
    open: (sessionResumeToken?: string) => {
      onOpen();
      onMessage(
        JSON.stringify({
          type: "session",
          message: {
            type: "status",
            payload: {
              status: "server_info",
              serverId: "srv",
              ...(sessionResumeToken ? { sessionResumeToken } : {}),
              features: { multiplayer: true },
            },
          },
        }),
      );
    },
    message: (message: unknown) => onMessage(JSON.stringify({ type: "session", message })),
    close: (event: unknown) => onClose(event),
  };
}

const clients: DaemonClient[] = [];
afterEach(async () => {
  await Promise.all(clients.map((client) => client.close()));
  clients.length = 0;
  vi.useRealTimers();
});

async function connectedClient(pair: ReturnType<typeof createTransportPair>) {
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "people_test",
    transportFactory: pair.factory,
    reconnect: { baseDelayMs: 10, maxDelayMs: 10 },
  });
  clients.push(client);
  const connecting = client.connect();
  pair.open();
  await connecting;
  return client;
}

test("close code 4403 is terminal: no reconnect, and the reason says why", async () => {
  vi.useFakeTimers();
  const pair = createTransportPair();
  const client = await connectedClient(pair);

  pair.close({ code: 4403, reason: "Removed by host" });
  await vi.advanceTimersByTimeAsync(1_000);

  expect(client.removedByHost).toBe(true);
  expect(client.getConnectionState()).toEqual({
    status: "disconnected",
    reason: REMOVED_BY_HOST_REASON,
  });
  expect(client.lastError).toBe(REMOVED_BY_HOST_REASON);
  client.ensureConnected();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(pair.opened()).toBe(1);
});

test("the in-band removal notice is terminal even when the relay drops the close code", async () => {
  vi.useFakeTimers();
  const pair = createTransportPair();
  const client = await connectedClient(pair);

  pair.message({ type: "daemon.people.removed", payload: { blocked: true } });
  pair.close({ code: 1012, reason: "Server disconnected" });
  await vi.advanceTimersByTimeAsync(1_000);

  expect(client.removedByHost).toBe(true);
  expect(pair.opened()).toBe(1);
});

test("an ordinary close still reconnects", async () => {
  vi.useFakeTimers();
  const pair = createTransportPair();
  const client = await connectedClient(pair);

  pair.close({ code: 1006, reason: "" });
  await vi.advanceTimersByTimeAsync(1_000);

  expect(client.removedByHost).toBe(false);
  expect(pair.opened()).toBe(2);
});

test("a refused people request throws its code", async () => {
  const pair = createTransportPair();
  const client = await connectedClient(pair);

  const removing = client.removePerson({ sessionId: "sess-2", block: true });
  const request = JSON.parse(pair.sent.at(-1)!).message as Record<string, unknown>;
  expect(request).toMatchObject({
    type: "daemon.people.remove.request",
    sessionId: "sess-2",
    block: true,
  });
  pair.message({
    type: "daemon.people.remove.response",
    payload: {
      requestId: request.requestId,
      ok: false,
      error: { code: "not_owner", message: "Only the owner can remove people" },
    },
  });
  await expect(removing).rejects.toEqual(
    new PeopleRequestError("not_owner", "Only the owner can remove people"),
  );
});

test("resume credentials stay private, survive transient reconnect and rotate after a cold host", async () => {
  vi.useFakeTimers();
  const pair = createTransportPair();
  const client = await connectedClient(pair);
  const messages: unknown[] = [];
  client.subscribeRawMessages((message) => messages.push(message));
  pair.message({
    type: "status",
    payload: {
      status: "server_info",
      serverId: "srv",
      sessionResumeToken: "private-resume",
      features: { multiplayer: true },
    },
  });
  expect(client.getLastServerInfoMessage()).not.toHaveProperty("sessionResumeToken");
  expect(JSON.stringify(messages)).not.toContain("private-resume");
  expect(JSON.stringify(client)).not.toContain("private-resume");
  pair.close({ code: 1006 });
  await vi.advanceTimersByTimeAsync(100);
  pair.open("rotated-after-restart");
  const hellos = () =>
    pair.sent.map((value) => JSON.parse(value)).filter((value) => value.type === "hello");
  expect(hellos().at(-1)).toMatchObject({ sessionResumeToken: "private-resume" });
  pair.close({ code: 1006 });
  await vi.advanceTimersByTimeAsync(100);
  pair.open();
  expect(hellos().at(-1)).toMatchObject({ sessionResumeToken: "rotated-after-restart" });
  pair.close({ code: 1006 });
  await vi.advanceTimersByTimeAsync(100);
  pair.open();
  expect(hellos().at(-1)).not.toHaveProperty("sessionResumeToken");
});

test("retargeting a client never sends the previous host's resume credential", async () => {
  vi.useFakeTimers();
  const pair = createTransportPair();
  const config = {
    url: "ws://first",
    clientId: "scoped-device",
    transportFactory: pair.factory,
    reconnect: { baseDelayMs: 10, maxDelayMs: 10 },
  };
  const client = new DaemonClient(config);
  clients.push(client);
  const ready = client.connect();
  pair.open("first-host-secret");
  await ready;
  config.url = "ws://second";
  pair.close({ code: 1006 });
  await vi.advanceTimersByTimeAsync(100);
  pair.open();
  const hello = pair.sent
    .map((frame) => JSON.parse(frame))
    .findLast((frame) => frame.type === "hello");
  expect(hello).not.toHaveProperty("sessionResumeToken");
});

test("an explicit retry after removal never reuses the removed session credential", async () => {
  const pair = createTransportPair();
  const client = await connectedClient(pair);
  pair.message({
    type: "status",
    payload: { status: "server_info", serverId: "srv", sessionResumeToken: "removed-secret" },
  });
  pair.message({ type: "daemon.people.removed", payload: { blocked: false } });
  pair.close({ code: 1012 });
  const retry = client.connect();
  pair.open("new-session");
  await retry;
  const hello = pair.sent
    .map((frame) => JSON.parse(frame))
    .findLast((frame) => frame.type === "hello");
  expect(hello).not.toHaveProperty("sessionResumeToken");
});
