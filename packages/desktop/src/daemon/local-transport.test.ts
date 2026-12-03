import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import { expect, test, vi } from "vitest";
import { DaemonClient } from "../../../client/src/daemon-client.js";
import { createTestopenKalsDaemon } from "../../../server/src/server/test-utils/openkals-daemon.js";
import { hashDaemonPassword } from "../../../server/src/server/auth.js";
import { PeopleStore } from "../../../server/src/server/identity/people-store.js";
import { PeopleService } from "../../../server/src/server/identity/people-service.js";
import {
  buildLocalDaemonTransportUrl,
  createDesktopLocalDaemonTransportFactory,
} from "../../../app/src/desktop/daemon/desktop-daemon-transport";
import type { LocalDaemonTransportEvent } from "../../../app/src/desktop/daemon/local-daemon-transport-rpc";
import {
  closeAllTransportSessions,
  closeLocalTransportSession,
  openLocalTransportSession,
  sendLocalTransportMessage,
} from "./local-transport.js";

const bridge = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("electron", () => ({
  BrowserWindow: { getAllWindows: () => [{ webContents: { send: bridge.send } }] },
}));

test("local desktop controls an owned password-protected host without Firebase while browsers wait for approval", async () => {
  vi.stubGlobal("__DEV__", false);
  vi.stubGlobal("window", { openkalsDesktop: {} });
  const { buildClientConfig } = await import("../../../app/src/utils/test-daemon-connection");
  const directory = await mkdtemp(path.join(tmpdir(), "desktop-steering-"));
  const password = "test-desktop-password";
  const daemon = await createTestopenKalsDaemon({
    desktopManaged: true,
    auth: { password: hashDaemonPassword(password) },
    corsAllowedOrigins: ["http://localhost"],
    peopleServiceFactory: async ({ openkalsHome, logger }) => {
      const store = new PeopleStore({ openkalsHome });
      await store.load();
      await store.setOwner({ uid: "retained-owner", email: null });
      return new PeopleService({ store, logger, verifier: null });
    },
  });
  const url = `ws://127.0.0.1:${daemon.port}/ws`;
  const listeners = new Set<(event: LocalDaemonTransportEvent) => void>();
  bridge.send.mockImplementation((_channel: string, event: LocalDaemonTransportEvent) => {
    for (const listener of listeners) listener(event);
  });
  const factory = createDesktopLocalDaemonTransportFactory({
    openSession: openLocalTransportSession,
    sendMessage: sendLocalTransportMessage,
    closeSession: async (id) => closeLocalTransportSession(id),
    listenToEvents: async (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  })!;
  const config = await buildClientConfig(
    {
      id: "local-desktop",
      type: "directTcp",
      endpoint: `127.0.0.1:${daemon.port}`,
      password,
    },
    undefined,
    undefined,
    {
      getClientId: async () => "desktop",
      resolveAppVersion: () => "2.8.2",
      createLocalTransportFactory: () => factory,
      buildLocalTransportUrl: buildLocalDaemonTransportUrl,
    },
  );
  const desktop = new DaemonClient({
    ...config,
    webSocketFactory: (target, options) =>
      new WebSocket(target, options?.protocols, { origin: "http://localhost" }),
  });
  const browser = new DaemonClient({
    url,
    clientId: "browser",
    password,
    reconnect: { enabled: false },
    webSocketFactory: (target, options) =>
      new WebSocket(target, options?.protocols, { origin: "http://localhost" }),
  });
  const wrongPassword = new DaemonClient({
    url,
    clientId: "wrong-password",
    password: "wrong-password",
    transportFactory: factory,
    reconnect: { enabled: false },
  });
  const ownerFile = path.join(daemon.openkalsHome, "people.json");
  const ownerBefore = await readFile(ownerFile, "utf8");
  try {
    await Promise.all([desktop.connect(), browser.connect()]);
    expect((await desktop.getSteering()).access).toEqual({ canSteer: true, status: "owner" });
    expect((await browser.getSteering()).access).toEqual({ canSteer: false, status: "pending" });
    const agent = await desktop.createAgent({
      provider: "codex",
      cwd: directory,
      modeId: "auto",
      title: "Local desktop regression",
    });
    await desktop.sendMessage(agent.id, "Local follow-up without Firebase");
    await desktop.waitForAgentUpsert(agent.id, (entry) => entry.status === "idle");
    await expect(browser.sendMessage(agent.id, "Unapproved browser")).rejects.toMatchObject({
      code: "steer_pending_approval",
    });
    await expect(browser.cancelAgent(agent.id)).rejects.toMatchObject({
      code: "steer_pending_approval",
    });
    expect(await readFile(ownerFile, "utf8")).toBe(ownerBefore);
    await expect(wrongPassword.connect()).rejects.toThrow();
  } finally {
    await Promise.all([desktop.close(), browser.close(), wrongPassword.close()]);
    closeAllTransportSessions();
    await daemon.close();
    await rm(directory, { recursive: true, force: true });
    bridge.send.mockReset();
    vi.unstubAllGlobals();
  }
}, 30_000);

test.each([
  "ws://example.com:1234/ws",
  "ws://127.0.0.1:1234/other",
  "ws://127.0.0.1:1234/ws?password=bad",
  "ws://user:password@127.0.0.1:1234/ws",
  "https://127.0.0.1:1234/ws",
])("desktop local TCP refuses an unsafe destination %s", (url) => {
  expect(() => openLocalTransportSession({ transportType: "tcp", transportPath: url })).toThrow();
});

test("a fresh desktop-managed host has local ownership without a Firebase account", async () => {
  const daemon = await createTestopenKalsDaemon({ desktopManaged: true });
  const desktop = new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    clientId: "fresh-desktop",
  });
  try {
    await desktop.connect();
    const steering = await desktop.getSteering();
    expect(steering.access).toEqual({ canSteer: true, status: "owner" });
    expect(steering.owner?.uid).toMatch(/^local-desktop:/);
    expect(steering.owner?.email).toBeNull();
    expect(steering.canManage).toBe(true);
  } finally {
    await desktop.close();
    await daemon.close();
  }
});
