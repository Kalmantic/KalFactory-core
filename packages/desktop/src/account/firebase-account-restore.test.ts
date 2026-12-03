import { mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AccountServiceError } from "./account-session.js";
import {
  createFirebaseAccountService,
  type AccountCredentialStore,
  type AccountSignInClock,
} from "./firebase-account-service.js";
import type { FirebaseAuthSdk, FirebaseAuthUser } from "./firebase-auth-sdk.js";
import { googleAuthContinueUrl } from "./google-sign-in-callback.js";

const microsoftUser: FirebaseAuthUser = {
  uid: "synthetic-microsoft-user",
  email: "person@example.test",
  displayName: "Synthetic Microsoft Person",
  refreshToken: "synthetic-microsoft-refresh",
  idToken: "synthetic-microsoft-id",
};
const restoredUser: FirebaseAuthUser = {
  ...microsoftUser,
  displayName: "Restored Microsoft Person",
  refreshToken: "synthetic-rotated-refresh",
  idToken: "synthetic-rotated-id",
};
const restoredSnapshot = {
  signedIn: true,
  email: restoredUser.email,
  displayName: restoredUser.displayName,
};

describe("saved Microsoft-origin account restore", () => {
  it("durably restores and rotates across fresh services, then keeps a third instance signed out", async () => {
    const fixture = await mkdtemp(path.join(tmpdir(), "openkals-account-restore-"));
    const credentialFile = path.join(fixture, "synthetic-refresh.txt");
    const providers: string[] = [];
    const restoredInputs: string[] = [];
    try {
      {
        const first = createFirebaseAccountService({
          store: fileCredentialStore(credentialFile),
          clock: fixedClock(1_000),
          auth: authPort({
            async createOAuthAuthUri(input) {
              providers.push(input.providerId);
              expect(input.continueUri).toBe(googleAuthContinueUrl());
              return {
                authUri: "https://login.microsoftonline.com/authorize?state=synthetic-state",
                sessionId: "synthetic-session",
                state: "synthetic-state",
              };
            },
            async signInWithOAuthCallback(input) {
              providers.push(input.providerId);
              expect(input).toEqual({
                providerId: "microsoft.com",
                sessionId: "synthetic-session",
                requestUri: `${googleAuthContinueUrl()}?code=synthetic-code&state=synthetic-state`,
              });
              return microsoftUser;
            },
          }),
          captureGoogleRedirect: async () =>
            new URL(`${googleAuthContinueUrl()}?code=synthetic-code&state=synthetic-state`),
        });
        expect(await first.signInMicrosoft()).toEqual({
          signedIn: true,
          email: microsoftUser.email,
          displayName: microsoftUser.displayName,
        });
      }
      expect(providers).toEqual(["microsoft.com", "microsoft.com"]);
      expect(await fileCredentialStore(credentialFile).read()).toBe(microsoftUser.refreshToken);
      {
        const second = createFirebaseAccountService({
          store: fileCredentialStore(credentialFile),
          auth: authPort({
            async restoreWithRefreshToken(token) {
              restoredInputs.push(token);
              return restoredUser;
            },
          }),
        });
        const snapshot = await second.snapshot();
        expect(snapshot).toEqual(restoredSnapshot);
        expect(JSON.stringify(snapshot)).not.toContain(restoredUser.uid);
        expect(JSON.stringify(snapshot)).not.toContain(restoredUser.refreshToken);
        expect(JSON.stringify(snapshot)).not.toContain(restoredUser.idToken);
        expect(await fileCredentialStore(credentialFile).read()).toBe(restoredUser.refreshToken);
        expect(await second.signOut()).toEqual({ signedIn: false });
      }
      expect(restoredInputs).toEqual([microsoftUser.refreshToken]);
      const thirdRestoreInputs: string[] = [];
      const third = createFirebaseAccountService({
        store: fileCredentialStore(credentialFile),
        auth: authPort({
          async restoreWithRefreshToken(token) {
            thirdRestoreInputs.push(token);
            return restoredUser;
          },
        }),
      });
      expect(await third.snapshot()).toEqual({ signedIn: false });
      expect(await third.updateAuthorizationLease()).toBeNull();
      expect(await fileCredentialStore(credentialFile).read()).toBeNull();
      expect(thirdRestoreInputs).toEqual([]);
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it("shares one cold refresh and rotation across snapshot and concurrent updater authorization", async () => {
    const store = memoryStore(microsoftUser.refreshToken);
    const entered = deferred<void>();
    const release = deferred<FirebaseAuthUser>();
    const inputs: string[] = [];
    const accounts = createFirebaseAccountService({
      store,
      auth: authPort({
        async restoreWithRefreshToken(token) {
          inputs.push(token);
          entered.resolve();
          return release.promise;
        },
      }),
    });
    const snapshot = accounts.snapshot();
    const lease = accounts.updateAuthorizationLease();
    const authorization = accounts.updateAuthorization();
    try {
      await entered.promise;
      expect(inputs).toEqual([microsoftUser.refreshToken]);
      release.resolve(restoredUser);
      expect(await snapshot).toEqual(restoredSnapshot);
      const restoredLease = await lease;
      expect(restoredLease).toMatchObject({ uid: restoredUser.uid, idToken: restoredUser.idToken });
      expect(restoredLease?.isCurrent()).toBe(true);
      expect(await authorization).toEqual({ uid: restoredUser.uid, idToken: restoredUser.idToken });
      expect(inputs).toEqual([microsoftUser.refreshToken]);
      expect(store.writes).toEqual([restoredUser.refreshToken]);
    } finally {
      release.resolve(restoredUser);
      await Promise.allSettled([snapshot, lease, authorization]);
    }
  });

  it("fails closed on transient restore failure while preserving the saved token for retry", async () => {
    const store = memoryStore(microsoftUser.refreshToken);
    const inputs: string[] = [];
    const accounts = createFirebaseAccountService({
      store,
      auth: authPort({
        async restoreWithRefreshToken(token) {
          inputs.push(token);
          if (inputs.length === 1) {
            throw new AccountServiceError("unavailable", "Synthetic temporary service failure");
          }
          return restoredUser;
        },
      }),
    });
    expect(await accounts.snapshot()).toEqual({ signedIn: false });
    expect(await store.read()).toBe(microsoftUser.refreshToken);
    expect(store.clearCount()).toBe(0);
    expect(store.writes).toEqual([]);
    expect(await accounts.snapshot()).toEqual(restoredSnapshot);
    expect(inputs).toEqual([microsoftUser.refreshToken, microsoftUser.refreshToken]);
    expect(store.writes).toEqual([restoredUser.refreshToken]);
  });

  it("clears a terminally invalid saved credential without admitting another restore", async () => {
    const store = memoryStore(microsoftUser.refreshToken);
    const inputs: string[] = [];
    const accounts = createFirebaseAccountService({
      store,
      auth: authPort({
        async restoreWithRefreshToken(token) {
          inputs.push(token);
          return null;
        },
      }),
    });
    expect(await accounts.snapshot()).toEqual({ signedIn: false });
    expect(await store.read()).toBeNull();
    expect(store.clearCount()).toBe(1);
    expect(await accounts.updateAuthorizationLease()).toBeNull();
    expect(accounts.uid()).toBeNull();
    expect(inputs).toEqual([microsoftUser.refreshToken]);
  });

  it("sign-out revokes an existing lease and ignores a late pending refresh result", async () => {
    const store = memoryStore(microsoftUser.refreshToken);
    const entered = deferred<void>();
    const release = deferred<FirebaseAuthUser>();
    const inputs: string[] = [];
    const accounts = createFirebaseAccountService({
      store,
      auth: authPort({
        async restoreWithRefreshToken(token) {
          inputs.push(token);
          if (inputs.length === 1) return restoredUser;
          entered.resolve();
          return release.promise;
        },
      }),
    });
    const lease = await accounts.updateAuthorizationLease();
    expect(lease?.isCurrent()).toBe(true);
    const pending = accounts.updateAuthorizationLease();
    try {
      await entered.promise;
      expect(await accounts.signOut()).toEqual({ signedIn: false });
      expect(lease?.signal.aborted).toBe(true);
      expect(lease?.isCurrent()).toBe(false);
      expect(await store.read()).toBeNull();
      release.resolve({ ...restoredUser, refreshToken: "synthetic-late-refresh" });
      expect(await pending).toBeNull();
      expect(await accounts.snapshot()).toEqual({ signedIn: false });
      expect(inputs).toEqual([microsoftUser.refreshToken, restoredUser.refreshToken]);
      expect(store.writes).toEqual([restoredUser.refreshToken]);
      expect(store.clearCount()).toBe(1);
    } finally {
      release.resolve(restoredUser);
      await pending.catch(() => undefined);
    }
  });

  it("expired cold callback preserves an existing saved account and its restore path", async () => {
    const store = memoryStore(microsoftUser.refreshToken);
    const pendingStore = memoryStore(
      JSON.stringify({
        version: 1,
        providerId: "microsoft.com",
        sessionId: "synthetic-expired-session",
        continueUri: googleAuthContinueUrl(),
        state: "synthetic-expired-state",
        createdAt: 1_000,
        expiresAt: 121_000,
      }),
    );
    const inputs: string[] = [];
    let exchanges = 0;
    const accounts = createFirebaseAccountService({
      store,
      sessionIdStore: pendingStore,
      clock: fixedClock(121_000),
      auth: authPort({
        async signInWithOAuthCallback() {
          exchanges++;
          return microsoftUser;
        },
        async restoreWithRefreshToken(token) {
          inputs.push(token);
          return restoredUser;
        },
      }),
    });
    await expect(
      accounts.completeAuthReturn(
        new URL(
          `${googleAuthContinueUrl()}?code=synthetic-expired-code&state=synthetic-expired-state`,
        ),
      ),
    ).rejects.toMatchObject({ code: "sign_in_expired" });
    expect(await pendingStore.read()).toBeNull();
    expect(await store.read()).toBe(microsoftUser.refreshToken);
    expect(store.clearCount()).toBe(0);
    expect(store.writes).toEqual([]);
    expect(exchanges).toBe(0);
    expect(await accounts.snapshot()).toEqual(restoredSnapshot);
    expect(inputs).toEqual([microsoftUser.refreshToken]);
    expect(await store.read()).toBe(restoredUser.refreshToken);
  });
});

function fileCredentialStore(file: string): AccountCredentialStore {
  return {
    async read() {
      try {
        return await readFile(file, "utf8");
      } catch (error) {
        if (isMissingFile(error)) return null;
        throw error;
      }
    },
    async write(token) {
      await writeFile(file, token, { mode: 0o600 });
    },
    async clear() {
      try {
        await unlink(file);
      } catch (error) {
        if (!isMissingFile(error)) throw error;
      }
    },
  };
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function memoryStore(initial: string | null) {
  let value = initial;
  let clears = 0;
  const writes: string[] = [];
  return {
    async read() {
      return value;
    },
    async write(token: string) {
      value = token;
      writes.push(token);
    },
    async clear() {
      value = null;
      clears++;
    },
    writes,
    clearCount: () => clears,
  } satisfies AccountCredentialStore & { writes: string[]; clearCount(): number };
}

function authPort(overrides: Partial<FirebaseAuthSdk> = {}): FirebaseAuthSdk {
  const unexpected = async (): Promise<never> => {
    throw new Error("Unexpected auth port admission");
  };
  return {
    signInWithEmailAndPassword: unexpected,
    createUserWithEmailAndPassword: unexpected,
    createOAuthAuthUri: unexpected,
    signInWithOAuthCallback: unexpected,
    restoreWithRefreshToken: unexpected,
    ...overrides,
  };
}

function fixedClock(now: number): AccountSignInClock {
  return { now: () => now, schedule: () => () => {} };
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {
    throw new Error("Deferred not initialized");
  };
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}
