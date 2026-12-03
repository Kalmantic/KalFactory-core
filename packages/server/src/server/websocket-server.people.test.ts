import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Server as HTTPServer } from "http";
import type pino from "pino";
import { CLIENT_CAPS } from "@openkals/protocol/client-capabilities";
import type { AgentMessageAuthor } from "@openkals/protocol/multiplayer/message-author";
import type { AgentManager } from "./agent/agent-manager.js";
import type { AgentStorage } from "./agent/agent-storage.js";
import type { DownloadTokenStore } from "./file-download/token-store.js";
import type { DaemonConfigStore } from "./daemon-config-store.js";
import type { ScheduleService } from "./schedule/service.js";
import type { CheckoutDiffManager } from "./checkout-diff-manager.js";
import type { WorkspaceAutoName } from "./workspace-auto-name.js";
import { asInternals, createStub } from "./test-utils/class-mocks.js";
import { createProviderSnapshotManagerStub } from "./test-utils/session-stubs.js";
import { PeopleService } from "./identity/people-service.js";
import { PeopleStore } from "./identity/people-store.js";
import {
  IdTokenVerificationError,
  type FirebaseIdTokenVerifier,
} from "./identity/firebase-id-token.js";

type SocketListener = (...args: unknown[]) => void;

const wsModuleMock = vi.hoisted(() => {
  class MockWebSocketServer {
    on() {
      return this;
    }
    close() {}
  }
  return { MockWebSocketServer };
});

const sessionMock = vi.hoisted(() => {
  let nextId = 0;
  const authors = new Map<string, () => AgentMessageAuthor | undefined>();
  class MockSession {
    constructor(options: {
      clientId: string;
      getMessageAuthor: () => AgentMessageAuthor | undefined;
    }) {
      authors.set(options.clientId, options.getMessageAuthor);
    }
    readonly id = `sess-${++nextId}`;
    cleanup = vi.fn(async () => {});
    handleMessage = vi.fn(async () => {});
    updateClientCapabilities = vi.fn();
    clearAgentTimelineSubscription = vi.fn();
    getClientActivity = vi.fn(() => ({ deviceType: "web", focusedAgentId: "agent-1" }));
    getSessionId = vi.fn(() => this.id);
    resetPeakInflight = vi.fn();
    getRuntimeMetrics = vi.fn(() => ({ inflightRequests: 0, peakInflightRequests: 0 }));
  }
  return { MockSession, authors };
});

vi.mock("ws", () => ({ WebSocketServer: wsModuleMock.MockWebSocketServer }));
vi.mock("./session.js", () => ({ Session: sessionMock.MockSession }));
vi.mock("./push/index.js", () => ({
  createPushNotifications: () => ({ renew: () => {}, revoke: () => {}, send: async () => {} }),
}));

import { VoiceAssistantWebSocketServer } from "./websocket-server";

class MockSocket {
  readyState = 1;
  bufferedAmount = 0;
  sent: unknown[] = [];
  closedWith: { code: number; reason: string } | null = null;
  private listeners = new Map<string, SocketListener[]>();

  on(event: string, listener: SocketListener): void {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
  }
  once(event: string, listener: SocketListener): void {
    this.on(event, listener);
  }
  send(data: unknown): void {
    this.sent.push(data);
  }
  close(code?: number, reason?: string): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.closedWith = { code: code ?? 1000, reason: reason ?? "" };
    this.emit("close", code ?? 1000, reason ?? "");
  }
  emit(event: string, ...args: unknown[]): void {
    for (const handler of (this.listeners.get(event) ?? []).slice()) handler(...args);
  }
  messages(): { type: string; payload: Record<string, unknown> }[] {
    return this.sent
      .filter((data): data is string => typeof data === "string")
      .map((data) => JSON.parse(data))
      .filter((envelope) => envelope.type === "session")
      .map((envelope) => envelope.message);
  }
  lastOfType(type: string): Record<string, unknown> {
    const found = this.messages().filter((message) => message.type === type);
    const last = found.at(-1);
    if (!last) throw new Error(`No ${type} sent`);
    return last.payload;
  }
}

function logger() {
  const value = {
    child: vi.fn(() => value),
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
  return value;
}

const fakeVerifier: FirebaseIdTokenVerifier = {
  projectId: "demo",
  async verify(token) {
    const [uid, email] = token.split(":");
    if (!uid || token === "bad") {
      throw new IdTokenVerificationError("bad_signature", "bad");
    }
    return { uid, email: email ?? null, emailVerified: true, expiresAt: Date.now() / 1000 + 3600 };
  },
};

function createServer(input: { people: PeopleService; desktopManaged: boolean }) {
  return new VoiceAssistantWebSocketServer(
    createStub<HTTPServer>({}),
    createStub<pino.Logger>(logger()),
    "srv_test",
    createStub<AgentManager>({
      subscribe: vi.fn(() => () => {}),
      setAgentAttentionCallback: vi.fn(),
      getAgent: vi.fn(() => null),
      getMetricsSnapshot: vi.fn(() => ({})),
    }),
    createStub<AgentStorage>({}),
    createStub<DownloadTokenStore>({}),
    "/tmp/openkals-test",
    createStub<DaemonConfigStore>({
      onApply: vi.fn(() => () => {}),
      onChange: vi.fn(() => () => {}),
    }),
    null,
    { allowedOrigins: new Set(), people: input.people },
    createStub<WorkspaceAutoName>({}),
    undefined,
    undefined,
    undefined,
    undefined,
    "1.2.3-test",
    undefined,
    undefined,
    undefined,
    createStub<ScheduleService>({}),
    createStub<CheckoutDiffManager>({
      subscribe: vi.fn(),
      scheduleRefreshForCwd: vi.fn(),
      getMetrics: vi.fn(() => ({})),
      dispose: vi.fn(),
    }),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    createProviderSnapshotManagerStub().manager,
    { listen: "127.0.0.1:6767", desktopManaged: input.desktopManaged, getRelayConfig: () => null },
  );
}

interface Internals {
  attachSocket(ws: unknown, req: unknown): Promise<void>;
}

function loopbackRequest(headers?: Record<string, string>) {
  return {
    headers: { host: "127.0.0.1:6767", ...headers },
    socket: { remoteAddress: "127.0.0.1" },
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

describe("people on this computer", () => {
  let home: string;
  let store: PeopleStore;
  let server: VoiceAssistantWebSocketServer;

  async function connect(input: {
    clientId: string;
    relay?: boolean;
    headers?: Record<string, string>;
    sessionResumeToken?: string;
    secureResume?: boolean;
  }): Promise<MockSocket> {
    const socket = new MockSocket();
    if (input.relay) {
      await server.attachExternalSocket(socket, { transport: "relay" });
    } else {
      await asInternals<Internals>(server).attachSocket(socket, loopbackRequest(input.headers));
    }
    socket.emit(
      "message",
      JSON.stringify({
        type: "hello",
        clientId: input.clientId,
        ...(input.sessionResumeToken ? { sessionResumeToken: input.sessionResumeToken } : {}),
        ...(input.secureResume === false
          ? {}
          : { capabilities: { [CLIENT_CAPS.sessionResumeToken]: true } }),
        clientType: "mobile",
        protocolVersion: 1,
      }),
    );
    return socket;
  }

  async function rpc(socket: MockSocket, message: Record<string, unknown>) {
    const responseType = String(message.type).replace(/\.request$/, ".response");
    const before = socket.messages().filter((sent) => sent.type === responseType).length;
    socket.emit("message", JSON.stringify({ type: "session", message }));
    // Store writes hit the disk; wait for the response or the socket to close.
    for (let attempt = 0; attempt < 200; attempt += 1) {
      await flush();
      const after = socket.messages().filter((sent) => sent.type === responseType).length;
      if (after > before || socket.closedWith) return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  beforeEach(async () => {
    home = await mkdtemp(path.join(tmpdir(), "people-ws-"));
    store = new PeopleStore({ openkalsHome: home });
    await store.load();
    server = createServer({
      people: new PeopleService({
        store,
        verifier: fakeVerifier,
        logger: createStub<pino.Logger>(logger()),
      }),
      desktopManaged: true,
    });
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  test("advertises the multiplayer feature", async () => {
    const socket = await connect({ clientId: "c1" });
    const info = socket.messages()[0]?.payload as { features?: Record<string, boolean> };
    expect(info.features?.multiplayer).toBe(true);
    expect(info.features?.agentMessageAuthors).toBe(true);
  });

  test("only the desktop's local session can set the owner", async () => {
    const browser = await connect({ clientId: "browser", headers: { origin: "http://x" } });
    await rpc(browser, {
      type: "daemon.owner.set.request",
      requestId: "r1",
      owner: { uid: "uid-owner", email: "o@example.com" },
    });
    expect(browser.lastOfType("daemon.owner.set.response")).toMatchObject({ ok: false });

    const proxied = await connect({
      clientId: "proxied",
      headers: { "x-forwarded-for": "1.2.3.4" },
    });
    await rpc(proxied, {
      type: "daemon.owner.set.request",
      requestId: "r2",
      owner: { uid: "uid-owner", email: "o@example.com" },
    });
    expect(proxied.lastOfType("daemon.owner.set.response")).toMatchObject({ ok: false });

    const relay = await connect({ clientId: "relay", relay: true });
    await rpc(relay, {
      type: "daemon.owner.set.request",
      requestId: "r3",
      owner: { uid: "uid-owner", email: "o@example.com" },
    });
    expect(relay.lastOfType("daemon.owner.set.response")).toMatchObject({ ok: false });
    expect(store.getOwner()).toBeNull();

    const desktop = await connect({ clientId: "desktop-owner-sync" });
    await rpc(desktop, {
      type: "daemon.owner.set.request",
      requestId: "r4",
      owner: { uid: "uid-owner", email: "o@example.com" },
    });
    expect(desktop.lastOfType("daemon.owner.set.response")).toMatchObject({ ok: true });
    expect(store.getOwner()).toMatchObject({ uid: "uid-owner" });
  });

  test.each([false, true])(
    "a copied client id cannot inherit the owner's identity (disconnected=%s)",
    async (disconnect) => {
      await store.setOwner({ uid: "owner", email: "owner@example.test" });
      const owner = await connect({ clientId: "shared-client-id", relay: true });
      await rpc(owner, {
        type: "daemon.identity.present.request",
        requestId: "owner",
        idToken: "owner:owner@example.test",
      });
      if (disconnect) owner.close();
      const stranger = await connect({ clientId: "shared-client-id", relay: true });
      await rpc(stranger, { type: "daemon.people.list.request", requestId: "list" });
      expect(stranger.lastOfType("daemon.people.list.response")).toMatchObject({
        canManage: false,
        people: expect.arrayContaining([
          expect.objectContaining({ isYou: true, identity: null, isOwner: false }),
        ]),
      });
    },
  );

  test("a private resume token retains the owner across direct and relay sockets", async () => {
    await store.setOwner({ uid: "owner", email: "owner@example.test" });
    const owner = await connect({ clientId: "owner-device", relay: true });
    const token = owner.lastOfType("status").sessionResumeToken;
    expect(token).toEqual(expect.any(String));
    await rpc(owner, {
      type: "daemon.identity.present.request",
      requestId: "owner",
      idToken: "owner:owner@example.test",
    });
    owner.close();
    const resumed = await connect({
      clientId: "owner-device",
      sessionResumeToken: String(token),
      headers: { origin: "http://x" },
    });
    await rpc(resumed, { type: "daemon.people.list.request", requestId: "resumed" });
    expect(resumed.lastOfType("daemon.people.list.response")).toMatchObject({
      canManage: true,
      people: [
        expect.objectContaining({
          isYou: true,
          identity: expect.objectContaining({ uid: "owner" }),
        }),
      ],
    });
    const reused = await connect({
      clientId: "different-device",
      relay: true,
      sessionResumeToken: String(token),
    });
    expect(reused.closedWith?.reason).toBe("Invalid session resume");
    const stranger = await connect({
      clientId: "owner-device",
      relay: true,
      sessionResumeToken: "unknown-old-daemon-token",
    });
    await rpc(stranger, { type: "daemon.people.list.request", requestId: "new-daemon" });
    expect(stranger.lastOfType("daemon.people.list.response")).toMatchObject({ canManage: false });
  });

  test("legacy clients receive no resume secret and cannot inherit a remembered identity", async () => {
    const first = await connect({ clientId: "legacy", relay: true, secureResume: false });
    expect(first.lastOfType("status")).not.toHaveProperty("sessionResumeToken");
    await rpc(first, {
      type: "daemon.identity.present.request",
      requestId: "signed-in",
      idToken: "alice:alice@example.test",
    });
    first.close();
    const next = await connect({ clientId: "legacy", relay: true, secureResume: false });
    expect(next.lastOfType("status")).not.toHaveProperty("sessionResumeToken");
    await rpc(next, { type: "daemon.people.list.request", requestId: "list" });
    expect(next.lastOfType("daemon.people.list.response")).toMatchObject({
      people: [expect.objectContaining({ identity: null, isYou: true })],
    });
  });

  test("the list shows identity, owner and you", async () => {
    await store.setOwner({ uid: "uid-owner", email: "o@example.com" });
    const owner = await connect({ clientId: "phone", relay: true });
    const guest = await connect({ clientId: "guest", headers: { origin: "http://x" } });
    await rpc(owner, {
      type: "daemon.identity.present.request",
      requestId: "p1",
      idToken: "uid-owner:o@example.com",
    });
    expect(owner.lastOfType("daemon.identity.present.response")).toMatchObject({
      ok: true,
      identity: { uid: "uid-owner", email: "o@example.com", emailVerified: true },
    });

    await rpc(owner, { type: "daemon.people.list.request", requestId: "l1" });
    const list = owner.lastOfType("daemon.people.list.response") as {
      people: Record<string, unknown>[];
      canManage: boolean;
    };
    expect(list.canManage).toBe(true);
    expect(list.people).toHaveLength(2);
    const ownerRow = list.people.find((person) => person.isYou === true);
    expect(ownerRow).toMatchObject({
      isOwner: true,
      transport: "relay",
      local: false,
      deviceType: "web",
      focusedAgentId: "agent-1",
      clientType: "mobile",
    });
    const guestRow = list.people.find((person) => person.isYou === false);
    expect(guestRow).toMatchObject({ isOwner: false, identity: null, transport: "direct" });

    await rpc(guest, { type: "daemon.people.list.request", requestId: "l2" });
    expect(guest.lastOfType("daemon.people.list.response")).toMatchObject({
      canManage: false,
      blocked: [],
    });
    void guest;
  });

  test("a bad token is refused and leaves the session unverified", async () => {
    const socket = await connect({ clientId: "c1", relay: true });
    await rpc(socket, { type: "daemon.identity.present.request", requestId: "p", idToken: "bad" });
    expect(socket.lastOfType("daemon.identity.present.response")).toMatchObject({
      ok: false,
      error: { code: "invalid_token" },
    });
  });

  test("session authors follow verified identity, sign-out and later sign-in", async () => {
    await store.setOwner({ uid: "alice", email: "alice@example.test" });
    const socket = await connect({ clientId: "author-client", relay: true });
    const author = sessionMock.authors.get("author-client")!;
    expect(author()).toMatchObject({ kind: "device", clientId: "author-client" });
    await rpc(socket, {
      type: "daemon.identity.present.request",
      requestId: "alice",
      idToken: "alice:alice@example.test",
    });
    const recorded = author();
    expect(recorded).toMatchObject({ kind: "person", uid: "alice", isOwner: true });
    await rpc(socket, {
      type: "daemon.identity.present.request",
      requestId: "invalid",
      idToken: "bad",
    });
    expect(author()).toEqual(recorded);
    await rpc(socket, {
      type: "daemon.identity.present.request",
      requestId: "clear",
      idToken: null,
    });
    expect(socket.lastOfType("daemon.identity.present.response")).toMatchObject({
      ok: true,
      identity: null,
    });
    expect(author()).toMatchObject({ kind: "device", clientId: "author-client" });
    await rpc(socket, {
      type: "daemon.identity.present.request",
      requestId: "bob",
      idToken: "bob:bob@example.test",
    });
    expect(author()).toMatchObject({ kind: "person", uid: "bob", isOwner: false });
    expect(recorded).toMatchObject({ kind: "person", uid: "alice", isOwner: true });
  });

  test.each([null, "bob:bob@example.test"])(
    "a delayed identity verification cannot undo a newer transition (%s)",
    async (nextToken) => {
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      const started = vi.fn();
      server = createServer({
        people: new PeopleService({
          store,
          logger: createStub<pino.Logger>(logger()),
          verifier: {
            projectId: "demo",
            async verify(token) {
              if (token.startsWith("alice:")) {
                started();
                await pending;
              }
              return fakeVerifier.verify(token);
            },
          },
        }),
        desktopManaged: true,
      });
      const socket = await connect({ clientId: "racing-client", relay: true });
      socket.emit(
        "message",
        JSON.stringify({
          type: "session",
          message: {
            type: "daemon.identity.present.request",
            requestId: "old",
            idToken: "alice:alice@example.test",
          },
        }),
      );
      await flush();
      expect(started).toHaveBeenCalledOnce();
      await rpc(socket, {
        type: "daemon.identity.present.request",
        requestId: "new",
        idToken: nextToken,
      });
      release();
      await flush();
      expect(socket.lastOfType("daemon.identity.present.response")).toMatchObject({
        requestId: "old",
        ok: false,
        error: { code: "identity_changed" },
      });
      const author = sessionMock.authors.get("racing-client")!();
      expect(author).toMatchObject(nextToken ? { kind: "person", uid: "bob" } : { kind: "device" });
    },
  );

  test("the owner removes and blocks a person; the block survives reconnect until unblocked", async () => {
    await store.setOwner({ uid: "uid-owner", email: "o@example.com" });
    const owner = await connect({ clientId: "phone", relay: true });
    await rpc(owner, {
      type: "daemon.identity.present.request",
      requestId: "p1",
      idToken: "uid-owner:o@example.com",
    });
    await rpc(owner, { type: "daemon.people.list.request", requestId: "l1" });
    const guest = await connect({ clientId: "guest", relay: true });
    await rpc(guest, {
      type: "daemon.identity.present.request",
      requestId: "p2",
      idToken: "uid-guest:g@example.com",
    });
    expect(owner.messages().some((message) => message.type === "daemon.people.changed")).toBe(true);

    await rpc(guest, { type: "daemon.people.list.request", requestId: "l-guest" });
    const guestSessionId = (
      guest.lastOfType("daemon.people.list.response").people as {
        sessionId: string;
        isYou: boolean;
      }[]
    ).find((person) => person.isYou)!.sessionId;

    // A guest cannot remove anyone.
    const ownerSessionId = (
      owner.lastOfType("daemon.people.list.response").people as {
        sessionId: string;
        isYou: boolean;
      }[]
    ).find((person) => person.isYou)!.sessionId;
    await rpc(guest, {
      type: "daemon.people.remove.request",
      requestId: "x",
      sessionId: ownerSessionId,
    });
    expect(guest.lastOfType("daemon.people.remove.response")).toMatchObject({
      ok: false,
      error: { code: "not_owner" },
    });

    // The owner cannot remove themselves.
    await rpc(owner, {
      type: "daemon.people.remove.request",
      requestId: "self",
      sessionId: ownerSessionId,
    });
    expect(owner.lastOfType("daemon.people.remove.response")).toMatchObject({
      error: { code: "cannot_remove_self" },
    });

    await rpc(owner, {
      type: "daemon.people.remove.request",
      requestId: "r",
      sessionId: guestSessionId,
      block: true,
    });
    expect(owner.lastOfType("daemon.people.remove.response")).toMatchObject({ ok: true });
    expect(guest.lastOfType("daemon.people.removed")).toMatchObject({ blocked: true });
    expect(guest.closedWith).toEqual({ code: 4403, reason: "Removed by host" });

    // The resumable entry is gone and the client id is blocked.
    const again = await connect({ clientId: "guest", relay: true });
    expect(again.closedWith?.code).toBe(4403);

    // A different device signing in as the blocked account is refused too.
    const otherDevice = await connect({ clientId: "guest-laptop", relay: true });
    await rpc(otherDevice, {
      type: "daemon.identity.present.request",
      requestId: "p3",
      idToken: "uid-guest:g@example.com",
    });
    expect(otherDevice.closedWith?.code).toBe(4403);

    await rpc(owner, { type: "daemon.people.list.request", requestId: "l2" });
    const list = owner.lastOfType("daemon.people.list.response") as {
      people: unknown[];
      blocked: { id: string; uid?: string; clientId?: string }[];
    };
    expect(list.people).toHaveLength(1);
    expect(list.blocked).toEqual([
      expect.objectContaining({ clientId: "guest", uid: "uid-guest", email: "g@example.com" }),
    ]);

    await rpc(owner, {
      type: "daemon.people.unblock.request",
      requestId: "u",
      blockId: list.blocked[0]!.id,
    });
    expect(owner.lastOfType("daemon.people.unblock.response")).toMatchObject({ ok: true });
    const back = await connect({ clientId: "guest", relay: true });
    expect(back.closedWith).toBeNull();
  });

  test("the desktop's local session can remove without presenting a token", async () => {
    const desktop = await connect({ clientId: "desktop" });
    const guest = await connect({ clientId: "guest", relay: true });
    const token = String(guest.lastOfType("status").sessionResumeToken);
    await rpc(guest, {
      type: "daemon.identity.present.request",
      requestId: "guest-identity",
      idToken: "guest:guest@example.test",
    });
    await rpc(guest, { type: "daemon.people.list.request", requestId: "l" });
    const guestSessionId = (
      guest.lastOfType("daemon.people.list.response").people as {
        sessionId: string;
        isYou: boolean;
      }[]
    ).find((person) => person.isYou)!.sessionId;
    await rpc(desktop, {
      type: "daemon.people.remove.request",
      requestId: "r",
      sessionId: guestSessionId,
    });
    expect(desktop.lastOfType("daemon.people.remove.response")).toMatchObject({ ok: true });
    expect(guest.closedWith?.code).toBe(4403);
    // Remove without block allows a fresh session, never the removed identity.
    const back = await connect({ clientId: "guest", relay: true, sessionResumeToken: token });
    expect(back.closedWith).toBeNull();
    expect(back.lastOfType("status").sessionResumeToken).not.toBe(token);
    await rpc(back, { type: "daemon.people.list.request", requestId: "fresh-list" });
    expect(back.lastOfType("daemon.people.list.response")).toMatchObject({
      people: expect.arrayContaining([expect.objectContaining({ isYou: true, identity: null })]),
    });
  });
});
