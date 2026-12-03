import { describe, expect, it, test } from "vitest";
import type { ConnectionState } from "@openkals/client/internal/daemon-client";
import {
  mountIdentityPresenter,
  type IdentityPresenterClient,
  type IdentityPresenterTimers,
} from "./identity-presenter";

const NOW = 1_800_000_000_000;

function token(expSeconds: number, label = "t"): string {
  return `${label}.${btoa(JSON.stringify({ exp: expSeconds })).replaceAll("=", "")}.sig`;
}

function fakeTimers() {
  let now = NOW;
  const pending: { at: number; callback: () => void; handle: number }[] = [];
  let next = 0;
  const timers: IdentityPresenterTimers = {
    now: () => now,
    setTimeout(callback, delayMs) {
      next += 1;
      pending.push({ at: now + delayMs, callback, handle: next });
      return next;
    },
    clearTimeout(handle) {
      const index = pending.findIndex((entry) => entry.handle === handle);
      if (index >= 0) pending.splice(index, 1);
    },
  };
  return {
    timers,
    pending,
    advance(ms: number) {
      now += ms;
      for (const entry of pending.filter((candidate) => candidate.at <= now)) {
        pending.splice(pending.indexOf(entry), 1);
        entry.callback();
      }
    },
  };
}

function fakeClient(options: {
  multiplayer: boolean;
  authors?: boolean;
  presentError?: { code: string };
}) {
  let listener: (state: ConnectionState) => void = () => {};
  const presented: string[] = [];
  const cleared: boolean[] = [];
  const client: IdentityPresenterClient = {
    subscribeConnectionStatus(next) {
      listener = next;
      next({ status: "idle" });
      return () => {
        listener = () => {};
      };
    },
    getLastServerInfoMessage: () => ({
      features: { multiplayer: options.multiplayer, agentMessageAuthors: options.authors === true },
    }),
    async clearIdentity() {
      cleared.push(true);
    },
    async presentIdentity(idToken) {
      presented.push(idToken);
      if (options.presentError) throw options.presentError;
      return { uid: "u" };
    },
  };
  return { client, presented, cleared, setState: (state: ConnectionState) => listener(state) };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

describe("identity presenter", () => {
  it("presents after connect and again five minutes before expiry", async () => {
    const clock = fakeTimers();
    const { client, presented, setState } = fakeClient({ multiplayer: true });
    const tokens = [token(NOW / 1000 + 3600, "a"), token(NOW / 1000 + 7200, "b")];
    let issued = 0;
    mountIdentityPresenter({
      client,
      timers: clock.timers,
      source: { getIdToken: async () => tokens[issued++] ?? null },
    });
    setState({ status: "connected" });
    await settle();
    expect(presented).toEqual([tokens[0]]);

    clock.advance(54 * 60_000);
    await settle();
    expect(presented).toHaveLength(1);
    clock.advance(2 * 60_000);
    await settle();
    expect(presented).toEqual(tokens);
  });

  it("presents nothing to a host without multiplayer", async () => {
    const clock = fakeTimers();
    const { client, presented, setState } = fakeClient({ multiplayer: false });
    mountIdentityPresenter({
      client,
      timers: clock.timers,
      source: { getIdToken: async () => token(NOW / 1000 + 3600) },
    });
    setState({ status: "connected" });
    await settle();
    expect(presented).toEqual([]);
  });

  it("stops after an unsupported answer until the next connect", async () => {
    const clock = fakeTimers();
    const { client, presented, setState } = fakeClient({
      multiplayer: true,
      presentError: { code: "unsupported" },
    });
    mountIdentityPresenter({
      client,
      timers: clock.timers,
      source: { getIdToken: async () => token(NOW / 1000 + 3600) },
    });
    setState({ status: "connected" });
    await settle();
    expect(presented).toHaveLength(1);
    expect(clock.pending).toHaveLength(0);
    setState({ status: "disconnected" });
    setState({ status: "connected" });
    await settle();
    expect(presented).toHaveLength(2);
  });

  it("presents again when the account changes, and stops on unmount", async () => {
    const clock = fakeTimers();
    const { client, presented, setState } = fakeClient({ multiplayer: true });
    let accountListener: () => void = () => {};
    const unmount = mountIdentityPresenter({
      client,
      timers: clock.timers,
      source: {
        getIdToken: async () => token(NOW / 1000 + 3600),
        subscribeAccountChanges: (listener) => {
          accountListener = listener;
          return () => {
            accountListener = () => {};
          };
        },
      },
    });
    setState({ status: "connected" });
    await settle();
    accountListener();
    await settle();
    expect(presented).toHaveLength(2);
    unmount();
    expect(clock.pending).toHaveLength(0);
    accountListener();
    await settle();
    expect(presented).toHaveLength(2);
  });

  it("does not present while signed out", async () => {
    const clock = fakeTimers();
    const { client, presented, setState } = fakeClient({ multiplayer: true });
    mountIdentityPresenter({
      client,
      timers: clock.timers,
      source: { getIdToken: async () => null },
    });
    setState({ status: "connected" });
    await settle();
    expect(presented).toEqual([]);
  });
});

test("definite sign-out clears a capable host, while transient token errors retain its binding", async () => {
  const clock = fakeTimers();
  const { client, presented, cleared, setState } = fakeClient({ multiplayer: true, authors: true });
  let accountChanged = () => {};
  let mode: "signed-in" | "failed" | "signed-out" = "signed-in";
  mountIdentityPresenter({
    client,
    timers: clock.timers,
    source: {
      async getIdToken() {
        if (mode === "failed") throw new Error("Temporary Keychain failure");
        return mode === "signed-in" ? token(NOW / 1000 + 3600) : null;
      },
      subscribeAccountChanges(listener) {
        accountChanged = listener;
        return () => {};
      },
    },
  });
  setState({ status: "connected" });
  await settle();
  expect(presented).toHaveLength(1);
  expect(cleared).toEqual([]);
  mode = "failed";
  accountChanged();
  await settle();
  expect(cleared).toEqual([]);
  expect(clock.pending).toHaveLength(1);
  mode = "signed-out";
  accountChanged();
  await settle();
  expect(cleared).toEqual([true]);
  expect(clock.pending).toHaveLength(0);
});
