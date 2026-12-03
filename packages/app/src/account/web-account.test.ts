import { describe, expect, it } from "vitest";
import { takeStashedPairingOffer } from "./offer-stash";
import { createWebAccountService } from "./web-account";
import type { IdentityToolkit, WebAccountUser } from "./identity-toolkit";

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem(key: string) {
      return values.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      values.set(key, value);
    },
    removeItem(key: string) {
      values.delete(key);
    },
  };
}

function user(): WebAccountUser {
  return {
    uid: "uid_1",
    email: "kashi@kalmantic.com",
    displayName: "Kashi",
    refreshToken: "refresh",
    idToken: "id",
  };
}

describe("web account", () => {
  it("sign-out wins over a pending account restore and notifies presenters", async () => {
    const storage = memoryStorage();
    storage.setItem("openfactory.account.refresh", "refresh");
    let release!: (value: WebAccountUser) => void;
    const pending = new Promise<WebAccountUser>((resolve) => {
      release = resolve;
    });
    const toolkit: IdentityToolkit = {
      createGoogleAuthUri: async () => ({
        authUri: "https://accounts.google.com/o",
        sessionId: "sid",
      }),
      signInWithGoogleCallback: async () => user(),
      restoreWithRefreshToken: async () => pending,
    };
    const accounts = createWebAccountService({
      toolkit,
      tokens: storage,
      ephemeral: storage,
      assign: { assign() {} },
    });
    let changes = 0;
    const unsubscribe = accounts.subscribeAccountChanges(() => {
      changes += 1;
    });
    const restoring = accounts.authorization();
    await accounts.signOut();
    expect(changes).toBe(1);
    release(user());
    expect(await restoring).toBeNull();
    expect(await accounts.snapshot()).toEqual({ signedIn: false });
    expect(storage.getItem("openfactory.account.refresh")).toBeNull();
    unsubscribe();
    await accounts.signOut();
    expect(changes).toBe(1);
  });

  it("stashes the pairing offer before redirecting to Google", async () => {
    const storage = memoryStorage();
    const assigned: string[] = [];
    const toolkit: IdentityToolkit = {
      createGoogleAuthUri: async (continueUri) => {
        expect(continueUri).toBe("https://openfactoryai-pair.web.app/");
        return { authUri: "https://accounts.google.com/o", sessionId: "sid" };
      },
      signInWithGoogleCallback: async () => user(),
      restoreWithRefreshToken: async () => null,
    };
    const accounts = createWebAccountService({
      toolkit,
      tokens: storage,
      ephemeral: storage,
      assign: { assign: (url) => assigned.push(url) },
    });
    await accounts.signInGoogle({
      href: "https://openfactoryai-pair.web.app/#offer=secret",
      continueUri: "https://openfactoryai-pair.web.app/",
    });
    expect(assigned).toEqual(["https://accounts.google.com/o"]);
    expect(takeStashedPairingOffer(storage)).toBe(
      "https://openfactoryai-pair.web.app/#offer=secret",
    );
  });

  it("completes Google return without requiring the offer on the callback URL", async () => {
    const storage = memoryStorage();
    storage.setItem("openfactory.account.googleSession", "sid");
    const toolkit: IdentityToolkit = {
      createGoogleAuthUri: async () => ({
        authUri: "https://accounts.google.com/o",
        sessionId: "sid",
      }),
      signInWithGoogleCallback: async (input) => {
        expect(input).toEqual({
          requestUri: "https://openfactoryai-pair.web.app/?code=1",
          sessionId: "sid",
        });
        expect(input.requestUri).not.toContain("offer");
        return user();
      },
      restoreWithRefreshToken: async () => null,
    };
    const accounts = createWebAccountService({
      toolkit,
      tokens: storage,
      ephemeral: storage,
      assign: { assign: () => undefined },
    });
    await expect(
      accounts.completeGoogleReturn("https://openfactoryai-pair.web.app/?code=1"),
    ).resolves.toEqual({
      signedIn: true,
      uid: "uid_1",
      email: "kashi@kalmantic.com",
      displayName: "Kashi",
    });
  });

  it("completes a Google return only once when bootstrap and the host list both run", async () => {
    const storage = memoryStorage();
    storage.setItem("openfactory.account.googleSession", "sid");
    let callbacks = 0;
    const toolkit: IdentityToolkit = {
      createGoogleAuthUri: async () => ({
        authUri: "https://accounts.google.com/o",
        sessionId: "sid",
      }),
      signInWithGoogleCallback: async () => {
        callbacks += 1;
        return user();
      },
      restoreWithRefreshToken: async () => user(),
    };
    const accounts = createWebAccountService({
      toolkit,
      tokens: storage,
      ephemeral: storage,
      assign: { assign: () => undefined },
    });
    const href = "https://openfactoryai-pair.web.app/?code=1";
    await expect(
      Promise.all([accounts.completeGoogleReturn(href), accounts.completeGoogleReturn(href)]),
    ).resolves.toEqual([
      {
        signedIn: true,
        uid: "uid_1",
        email: "kashi@kalmantic.com",
        displayName: "Kashi",
      },
      {
        signedIn: true,
        uid: "uid_1",
        email: "kashi@kalmantic.com",
        displayName: "Kashi",
      },
    ]);
    await expect(accounts.completeGoogleReturn(href)).resolves.toEqual({
      signedIn: true,
      uid: "uid_1",
      email: "kashi@kalmantic.com",
      displayName: "Kashi",
    });
    expect(callbacks).toBe(1);
  });

  it("refreshes the ID token before it expires, and keeps a fresh one", async () => {
    const storage = memoryStorage();
    storage.setItem("openfactory.account.refresh", "refresh-0");
    const nowMs = 1_800_000_000_000;
    const token = (expSeconds: number) =>
      `h.${btoa(JSON.stringify({ exp: expSeconds })).replaceAll("=", "")}.s`;
    const issued = [token(nowMs / 1000 + 120), token(nowMs / 1000 + 3600)];
    let restores = 0;
    const toolkit: IdentityToolkit = {
      createGoogleAuthUri: async () => ({ authUri: "x", sessionId: "sid" }),
      signInWithGoogleCallback: async () => user(),
      restoreWithRefreshToken: async () => {
        const idToken = issued[restores] ?? "";
        restores += 1;
        return { ...user(), refreshToken: `refresh-${restores}`, idToken };
      },
    };
    const accounts = createWebAccountService({
      toolkit,
      tokens: storage,
      ephemeral: storage,
      assign: { assign: () => undefined },
      now: () => nowMs,
    });
    expect(await accounts.authorization()).toEqual({ uid: "uid_1", idToken: issued[1] });
    expect(restores).toBe(2);
    expect(await accounts.authorization()).toEqual({ uid: "uid_1", idToken: issued[1] });
    expect(restores).toBe(2);
  });
});
