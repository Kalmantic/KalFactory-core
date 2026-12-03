import { describe, expect, it } from "vitest";
import { createTestopenKalsDaemon } from "../../../server/src/server/test-utils/openkals-daemon.js";
import { PeopleStore } from "../../../server/src/server/identity/people-store.js";
import { hashDaemonPassword } from "../../../server/src/server/auth.js";
import { getOrCreateServerId } from "../../../server/src/server/server-id.js";
import {
  createDaemonOwnerSync,
  createDaemonOwnerConnection,
  daemonWebSocketUrl,
  sendDaemonOwner,
  type DaemonOwner,
} from "./daemon-owner-sync.js";

function harness(options?: { failSends?: number }) {
  const sent: (DaemonOwner | null)[] = [];
  let failures = options?.failSends ?? 0;
  let restores = 0;
  const sync = createDaemonOwnerSync({
    async send(owner) {
      if (failures > 0) {
        failures -= 1;
        throw new Error("daemon down");
      }
      sent.push(owner);
    },
    async restoreAccount() {
      restores += 1;
    },
    log: () => {},
  });
  return { sync, sent, restores: () => restores };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("daemon owner sync", () => {
  it("sends nothing until the account state is known, and asks for it", async () => {
    const { sync, sent, restores } = harness();
    sync.daemonReady();
    await settle();
    expect(sent).toEqual([]);
    expect(restores()).toBe(1);
  });

  it("sends sign-in, sign-out and account switches, once each", async () => {
    const { sync, sent } = harness();
    sync.accountChanged({ uid: "u1", email: "a@example.com" });
    sync.accountChanged({ uid: "u1", email: "a@example.com" });
    sync.accountChanged(null);
    sync.accountChanged({ uid: "u2", email: null });
    await settle();
    expect(sent).toEqual([{ uid: "u1", email: "a@example.com" }, null, { uid: "u2", email: null }]);
  });

  it("re-sends the current owner when the daemon comes back", async () => {
    const { sync, sent } = harness({ failSends: 1 });
    sync.accountChanged({ uid: "u1", email: "a@example.com" });
    await settle();
    expect(sent).toEqual([]);
    sync.daemonReady();
    await settle();
    expect(sent).toEqual([{ uid: "u1", email: "a@example.com" }]);
  });

  it("maps listen addresses to WebSocket URLs", () => {
    expect(daemonWebSocketUrl("127.0.0.1:6767")).toBe("ws://127.0.0.1:6767/ws");
    expect(daemonWebSocketUrl("/tmp/openkals.sock")).toBe("ws+unix:///tmp/openkals.sock:/ws");
    expect(daemonWebSocketUrl("unix:///tmp/openkals.sock")).toBe(
      "ws+unix:///tmp/openkals.sock:/ws",
    );
  });
});

describe("password-protected owner registration", () => {
  it("sets and clears the owner through the real authenticated local daemon", async () => {
    const daemon = await createTestopenKalsDaemon({
      desktopManaged: true,
      auth: { password: hashDaemonPassword("owner-test-secret") },
    });
    const owner = { uid: "local-owner", email: "owner@example.test" };
    const store = new PeopleStore({ openkalsHome: daemon.openkalsHome });
    const serverId = getOrCreateServerId(daemon.openkalsHome);
    const connection = createDaemonOwnerConnection({
      readStatus: async () => ({
        serverId,
        home: daemon.openkalsHome,
        listen: `127.0.0.1:${daemon.port}`,
        status: "running",
        desktopManaged: true,
      }),
    });
    try {
      expect(
        await connection.authenticated({
          serverId,
          password: "owner-test-secret",
        }),
      ).toBe(true);
      await connection.send(owner);
      await store.load();
      expect(store.getOwner()).toMatchObject(owner);
      await connection.send(null);
      await store.load();
      expect(store.getOwner()).toBeNull();
    } finally {
      await daemon.close();
    }
  }, 20000);
});

describe("local owner connection credentials", () => {
  it("uses only the desktop-owned destination and rejects another host's credential", async () => {
    const sent: Parameters<typeof sendDaemonOwner>[0][] = [];
    let status = {
      serverId: "own",
      home: "/own",
      listen: "127.0.0.1:1234",
      status: "running",
      desktopManaged: true,
    };
    const connection = createDaemonOwnerConnection({
      readStatus: async () => status,
      send: async (request) => {
        sent.push(request);
      },
    });
    const owner = { uid: "account-owner", email: null };
    expect(await connection.authenticated({ serverId: "other", password: "other-secret" })).toBe(
      false,
    );
    await connection.send(owner);
    expect(sent).toEqual([{ listen: status.listen, owner }]);
    expect(await connection.authenticated({ serverId: "own", password: "own-secret" })).toBe(true);
    await connection.send(null);
    expect(sent[1]).toEqual({ listen: "127.0.0.1:1234", owner: null, password: "own-secret" });
    status = { ...status, home: "/another-home", listen: "127.0.0.1:4321" };
    await connection.send(owner);
    expect(sent[2]).toEqual({ listen: "127.0.0.1:4321", owner });
  });

  it("does not register an owner on a daemon the desktop does not manage", async () => {
    const sent: unknown[] = [];
    const connection = createDaemonOwnerConnection({
      readStatus: async () => ({
        serverId: "cli",
        home: "/cli",
        listen: "127.0.0.1:1234",
        status: "running",
        desktopManaged: false,
      }),
      send: async (request) => {
        sent.push(request);
      },
    });
    expect(await connection.authenticated({ serverId: "cli", password: "secret" })).toBe(false);
    await expect(connection.send({ uid: "owner", email: null })).rejects.toThrow(
      "desktop-managed daemon",
    );
    expect(sent).toEqual([]);
  });
});
