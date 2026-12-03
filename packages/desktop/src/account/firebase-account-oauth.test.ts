import { describe, expect, it } from "vitest";
import {
  createFirebaseAccountService,
  type AccountCredentialStore,
  type AccountSignInClock,
} from "./firebase-account-service.js";
import type { FirebaseAuthSdk, FirebaseAuthUser, OAuthAuthCallback } from "./firebase-auth-sdk.js";
import { googleAuthContinueUrl, oauthStateFromUrl } from "./google-sign-in-callback.js";
import {
  deliverGoogleAuthReturn,
  waitForGoogleAuthReturn,
  resetGoogleAuthReturnForTests,
} from "./google-sign-in-return.js";
import { AccountServiceError } from "./account-session.js";

const user: FirebaseAuthUser = {
  uid: "microsoft-user",
  email: "person@example.com",
  displayName: "Person",
  refreshToken: "refresh-ms",
  idToken: "id-ms",
};

describe("account OAuth attempts", () => {
  it("routes actual inbox callbacks by attempt state across sign-out and provider switch", async () => {
    const pending = memoryStore();
    const enteredA = deferred<void>();
    const enteredB = deferred<void>();
    const callbacks: OAuthAuthCallback[] = [];
    let attempts = 0;
    let captures = 0;
    const accounts = createFirebaseAccountService({
      store: memoryStore(),
      sessionIdStore: pending,
      auth: authPort({
        async createOAuthAuthUri() {
          const state = ++attempts === 1 ? "state-A" : "state-B";
          return {
            authUri: `https://identity.example/authorize?state=${state}`,
            sessionId: `session-${state}`,
            state,
          };
        },
        async signInWithOAuthCallback(callback) {
          callbacks.push(callback);
          return user;
        },
      }),
      captureGoogleRedirect: async (uri, signal) => {
        const state = oauthStateFromUrl(new URL(uri));
        if (!state) throw new Error("typed port missing state");
        const waiting = waitForGoogleAuthReturn(signal, state);
        (++captures === 1 ? enteredA : enteredB).resolve();
        return waiting;
      },
    });
    const operations: Promise<unknown>[] = [];
    try {
      const first = accounts.signInMicrosoft();
      operations.push(first);
      void first.catch(() => undefined);
      await enteredA.promise;
      await accounts.signOut();
      expect(await first).toEqual({ signedIn: false });
      const second = accounts.signInGoogle();
      operations.push(second);
      void second.catch(() => undefined);
      await enteredB.promise;
      expect(captures).toBe(2);
      const current = await pending.read();
      expect(deliverGoogleAuthReturn("openfactory://auth/google?code=stale&state=state-A")).toBe(
        "ignored",
      );
      expect(await pending.read()).toBe(current);
      expect(callbacks).toHaveLength(0);
      expect(deliverGoogleAuthReturn("openfactory://auth/google?code=current&state=state-B")).toBe(
        "waited",
      );
      expect(await second).toMatchObject({ signedIn: true });
      expect(callbacks.map((callback) => callback.providerId)).toEqual(["google.com"]);
    } finally {
      await accounts.signOut();
      await Promise.allSettled(operations);
      resetGoogleAuthReturnForTests();
    }
  });
  it("preserves cold attempt B after stale A state then completes the matching B callback", async () => {
    const record = pendingRecord({ state: "state-B" });
    const pending = memoryStore(record);
    const callbacks: OAuthAuthCallback[] = [];
    const accounts = createFirebaseAccountService({
      store: memoryStore("prior-account"),
      sessionIdStore: pending,
      clock: controlledClock(),
      auth: authPort({
        async signInWithOAuthCallback(callback) {
          callbacks.push(callback);
          return user;
        },
      }),
    });
    await expect(
      accounts.completeAuthReturn(new URL(`${googleAuthContinueUrl()}?code=old&state=state-A`)),
    ).rejects.toBeInstanceOf(AccountServiceError);
    expect(await pending.read()).toBe(record);
    expect(callbacks).toHaveLength(0);
    expect(
      await accounts.completeAuthReturn(
        new URL(`${googleAuthContinueUrl()}?code=current&state=state-B`),
      ),
    ).toMatchObject({ signedIn: true });
    expect(callbacks).toHaveLength(1);
  });

  it.each([
    "https://other.example/?code=one&state=state-test",
    `${googleAuthContinueUrl()}other?code=one&state=state-test`,
    `${googleAuthContinueUrl()}?state=state-test`,
    `${googleAuthContinueUrl()}?code=one&state=state-test&state=state-test`,
    `${googleAuthContinueUrl()}?error=access_denied&state=stale`,
  ])("preserves a valid cold pending record on invalid transport %s", async (uri) => {
    const record = pendingRecord();
    const pending = memoryStore(record);
    let exchanges = 0;
    const accounts = createFirebaseAccountService({
      store: memoryStore("prior-account"),
      sessionIdStore: pending,
      clock: controlledClock(),
      auth: authPort({
        async signInWithOAuthCallback() {
          exchanges++;
          return user;
        },
      }),
    });
    await expect(accounts.completeAuthReturn(new URL(uri))).rejects.toBeInstanceOf(
      AccountServiceError,
    );
    expect(await pending.read()).toBe(record);
    expect(exchanges).toBe(0);
  });

  it("rejects nonfinite hot creation before any pending write or browser admission", async () => {
    let reads = 0;
    let captures = 0;
    let writes = 0;
    const clock: AccountSignInClock = {
      now: () => (++reads === 1 ? Number.NaN : 1_000),
      schedule: () => () => {},
    };
    const pending: AccountCredentialStore = {
      async read() {
        return null;
      },
      async write() {
        writes++;
      },
      async clear() {},
    };
    const accounts = createFirebaseAccountService({
      store: memoryStore(),
      sessionIdStore: pending,
      clock,
      auth: authPort(),
      captureGoogleRedirect: async () => {
        captures++;
        return new URL(`${googleAuthContinueUrl()}?state=state-test&code=one`);
      },
    });
    await expect(accounts.signInMicrosoft()).rejects.toMatchObject({ code: "sign_in_expired" });
    expect(writes).toBe(0);
    expect(captures).toBe(0);
  });
  it("binds Microsoft callback to the stored provider and consumes the attempt once", async () => {
    const pending = memoryStore();
    const store = memoryStore("prior-account");
    const callbacks: OAuthAuthCallback[] = [];
    const auth = authPort({
      async signInWithOAuthCallback(callback) {
        callbacks.push(callback);
        return user;
      },
    });
    const accounts = createFirebaseAccountService({
      auth,
      store,
      sessionIdStore: pending,
      captureGoogleRedirect: async () => {
        expect(JSON.parse((await pending.read()) ?? "null")).toMatchObject({
          version: 1,
          providerId: "microsoft.com",
          sessionId: "session-ms",
          state: "state-test",
          continueUri: googleAuthContinueUrl(),
        });
        return new URL(
          `${googleAuthContinueUrl()}?state=state-test&code=code-ms&providerId=google.com`,
        );
      },
    });
    expect(await accounts.signInMicrosoft()).toMatchObject({ signedIn: true });
    expect(callbacks).toEqual([
      {
        providerId: "microsoft.com",
        sessionId: "session-ms",
        requestUri: `${googleAuthContinueUrl()}?state=state-test&code=code-ms&providerId=google.com`,
      },
    ]);
    expect(await pending.read()).toBeNull();
    await expect(
      accounts.completeAuthReturn(
        new URL(`${googleAuthContinueUrl()}?state=state-test&code=replay`),
      ),
    ).rejects.toMatchObject({ code: "sign_in_expired" });
    expect(callbacks).toHaveLength(1);
    expect(await store.read()).toBe("refresh-ms");
  });

  it("schedules only the remaining original lifetime after initiation", async () => {
    const clock = controlledClock();
    const accounts = createFirebaseAccountService({
      store: memoryStore(),
      clock,
      auth: authPort({
        async createOAuthAuthUri() {
          clock.advance(30_000);
          return {
            authUri: "https://login.microsoftonline.com/authorize?state=state-test",
            sessionId: "session-ms",
            state: "state-test",
          };
        },
      }),
      captureGoogleRedirect: async () =>
        new URL(`${googleAuthContinueUrl()}?state=state-test&code=one`),
    });
    await accounts.signInMicrosoft();
    expect(clock.delays).toEqual([90_000]);
    expect(clock.active()).toBe(0);
  });

  it.each([
    ["old bare session", "session-old"],
    ["missing state", pendingRecord({ state: undefined })],
    ["unknown version", pendingRecord({ version: 2 })],
    ["unknown provider", pendingRecord({ providerId: "other.com" })],
    ["changed continuation", pendingRecord({ continueUri: "https://other.example/" })],
    ["future creation", pendingRecord({ createdAt: 2_000, expiresAt: 122_000 })],
    ["extended lifetime", pendingRecord({ expiresAt: 121_001 })],
    ["nonfinite time", pendingRecord({ createdAt: null })],
    ["expired", pendingRecord({ createdAt: -119_000, expiresAt: 1_000 })],
  ])("rejects %s without changing the prior account", async (_label, record) => {
    const store = memoryStore("prior-account");
    const pending = memoryStore(record);
    let exchanges = 0;
    const accounts = createFirebaseAccountService({
      store,
      sessionIdStore: pending,
      clock: controlledClock(),
      auth: authPort({
        async signInWithOAuthCallback() {
          exchanges++;
          return user;
        },
      }),
    });
    await expect(
      accounts.completeAuthReturn(new URL(`${googleAuthContinueUrl()}?state=state-test&code=one`)),
    ).rejects.toMatchObject({ code: "sign_in_expired" });
    expect(exchanges).toBe(0);
    expect(await store.read()).toBe("prior-account");
    expect(await pending.read()).toBeNull();
  });

  it("cold completion uses the stored Microsoft provider and remaining lifetime", async () => {
    const clock = controlledClock(71_000);
    const callbacks: OAuthAuthCallback[] = [];
    const pending = memoryStore(pendingRecord());
    const accounts = createFirebaseAccountService({
      store: memoryStore(),
      sessionIdStore: pending,
      clock,
      auth: authPort({
        async signInWithOAuthCallback(callback) {
          callbacks.push(callback);
          return user;
        },
      }),
    });
    expect(
      await accounts.completeAuthReturn(
        new URL(`${googleAuthContinueUrl()}?state=state-test&code=cold`),
      ),
    ).toMatchObject({ signedIn: true });
    expect(clock.delays).toEqual([50_000]);
    expect(callbacks[0]?.providerId).toBe("microsoft.com");
    expect(clock.active()).toBe(0);
  });

  it("does not persist or open a browser after initiation consumed the lifetime", async () => {
    const clock = controlledClock();
    const pending = memoryStore();
    let captures = 0;
    const accounts = createFirebaseAccountService({
      store: memoryStore("prior-account"),
      sessionIdStore: pending,
      clock,
      auth: authPort({
        async createOAuthAuthUri() {
          clock.advance(120_000);
          return {
            authUri: "https://login.microsoftonline.com/authorize?state=state-test",
            sessionId: "session-ms",
            state: "state-test",
          };
        },
      }),
      captureGoogleRedirect: async () => {
        captures++;
        return new URL(`${googleAuthContinueUrl()}?state=state-test&code=one`);
      },
    });
    await expect(accounts.signInMicrosoft()).rejects.toMatchObject({ code: "sign_in_expired" });
    expect(captures).toBe(0);
    expect(await pending.read()).toBeNull();
    expect(clock.delays).toEqual([]);
  });

  it.each(["browser", "exchange"])(
    "rejects an expired %s result before account publication",
    async (phase) => {
      const clock = controlledClock();
      const store = memoryStore("prior-account");
      let exchanges = 0;
      const accounts = createFirebaseAccountService({
        store,
        clock,
        auth: authPort({
          async signInWithOAuthCallback() {
            exchanges++;
            if (phase === "exchange") clock.advance(120_000);
            return user;
          },
        }),
        captureGoogleRedirect: async () => {
          if (phase === "browser") clock.advance(120_000);
          return new URL(`${googleAuthContinueUrl()}?state=state-test&code=one`);
        },
      });
      await expect(accounts.signInMicrosoft()).rejects.toMatchObject({ code: "sign_in_expired" });
      expect(exchanges).toBe(phase === "exchange" ? 1 : 0);
      expect(await store.read()).toBe("prior-account");
    },
  );

  it("rechecks the deadline at queued credential-write admission", async () => {
    let admission = false;
    let reads = 0;
    const clock: AccountSignInClock = {
      now: () => (admission && ++reads > 1 ? 121_000 : 1_000),
      schedule: () => () => {},
    };
    const store = memoryStore("prior-account");
    const accounts = createFirebaseAccountService({
      store,
      clock,
      auth: authPort({
        async signInWithOAuthCallback() {
          admission = true;
          return user;
        },
      }),
      captureGoogleRedirect: async () =>
        new URL(`${googleAuthContinueUrl()}?state=state-test&code=one`),
    });
    await expect(accounts.signInMicrosoft()).rejects.toMatchObject({ code: "sign_in_expired" });
    expect(await store.read()).toBe("prior-account");
  });

  it("finishes a valid admitted credential commit even if its write completes after expiry", async () => {
    const clock = controlledClock();
    const admitted = deferred<void>();
    const completeWrite = deferred<void>();
    const stored = memoryStore("prior-account");
    const store: AccountCredentialStore = {
      ...stored,
      async write(token) {
        admitted.resolve();
        await completeWrite.promise;
        await stored.write(token);
      },
    };
    const accounts = createFirebaseAccountService({
      store,
      clock,
      auth: authPort(),
      captureGoogleRedirect: async () =>
        new URL(`${googleAuthContinueUrl()}?state=state-test&code=one`),
    });
    const signIn = accounts.signInMicrosoft();
    void signIn.catch(() => undefined);
    await admitted.promise;
    clock.advance(120_000);
    completeWrite.resolve();
    expect(await signIn).toMatchObject({ signedIn: true });
    expect(await stored.read()).toBe("refresh-ms");
    expect(accounts.uid()).toBe(user.uid);
  });

  it.each([
    ["?error=access_denied", "microsoft_cancelled"],
    ["?access_token=unsupported", "microsoft_unavailable"],
    ["?code=one&access_token=unsupported", "microsoft_unavailable"],
    ["?code=one#id_token=unsupported", "microsoft_unavailable"],
    ["?code=", "microsoft_unavailable"],
  ])("fails closed on Microsoft callback %s", async (query, code) => {
    let exchanges = 0;
    const store = memoryStore("prior-account");
    const accounts = createFirebaseAccountService({
      store,
      auth: authPort({
        async signInWithOAuthCallback() {
          exchanges++;
          return user;
        },
      }),
      captureGoogleRedirect: async () =>
        new URL(`${googleAuthContinueUrl()}?state=state-test&${query.slice(1)}`),
    });
    await expect(accounts.signInMicrosoft()).rejects.toMatchObject({ code });
    expect(exchanges).toBe(0);
    expect(await store.read()).toBe("prior-account");
  });

  it("rejects a foreign callback origin without exchanging credentials", async () => {
    let exchanges = 0;
    const accounts = createFirebaseAccountService({
      store: memoryStore(),
      auth: authPort({
        async signInWithOAuthCallback() {
          exchanges++;
          return user;
        },
      }),
      captureGoogleRedirect: async () => new URL("https://other.example/?code=one"),
    });
    await expect(accounts.signInMicrosoft()).rejects.toMatchObject({
      code: "microsoft_unavailable",
    });
    expect(exchanges).toBe(0);
  });

  it("maps browser transport errors to the selected provider without raw secrets", async () => {
    const accounts = createFirebaseAccountService({
      store: memoryStore(),
      auth: authPort(),
      captureGoogleRedirect: async () => {
        throw new AccountServiceError("google_timeout", "https://secret.example/?code=secret");
      },
    });
    await expect(accounts.signInMicrosoft()).rejects.toMatchObject({
      code: "microsoft_timeout",
      message: "Account provider sign-in could not complete",
    });
  });

  it("preserves the account when Firebase reports a credential collision", async () => {
    const store = memoryStore("prior-account");
    const accounts = createFirebaseAccountService({
      store,
      auth: authPort({
        async signInWithOAuthCallback() {
          throw new AccountServiceError(
            "account_exists_with_different_credential",
            "Use the original sign-in method",
          );
        },
      }),
      captureGoogleRedirect: async () =>
        new URL(`${googleAuthContinueUrl()}?state=state-test&code=one`),
    });
    await expect(accounts.signInMicrosoft()).rejects.toMatchObject({
      code: "account_exists_with_different_credential",
    });
    expect(await store.read()).toBe("prior-account");
  });

  it("keeps a newer attempt intact when a signed-out hot callback returns late", async () => {
    const pending = memoryStore();
    const firstEntered = deferred<AbortSignal>();
    const secondEntered = deferred<AbortSignal>();
    const firstReturn = deferred<URL>();
    const secondReturn = deferred<URL>();
    const callbacks: OAuthAuthCallback[] = [];
    let captures = 0;
    const accounts = createFirebaseAccountService({
      store: memoryStore(),
      sessionIdStore: pending,
      auth: authPort({
        async signInWithOAuthCallback(callback) {
          callbacks.push(callback);
          return user;
        },
      }),
      captureGoogleRedirect: async (_uri, signal) => {
        if (++captures === 1) {
          firstEntered.resolve(signal);
          return firstReturn.promise;
        }
        secondEntered.resolve(signal);
        return secondReturn.promise;
      },
    });
    const first = accounts.signInMicrosoft();
    const signal = await firstEntered.promise;
    await expect(accounts.signInGoogle()).rejects.toMatchObject({ code: "unavailable" });
    await accounts.signOut();
    expect(signal.aborted).toBe(true);
    const second = accounts.signInGoogle();
    await secondEntered.promise;
    const currentRecord = await pending.read();
    firstReturn.resolve(new URL(`${googleAuthContinueUrl()}?state=state-test&code=old`));
    expect(await first).toEqual({ signedIn: false });
    expect(await pending.read()).toBe(currentRecord);
    expect(callbacks).toHaveLength(0);
    secondReturn.resolve(new URL(`${googleAuthContinueUrl()}?state=state-test&code=current`));
    expect(await second).toMatchObject({ signedIn: true });
    expect(callbacks.map((callback) => callback.providerId)).toEqual(["google.com"]);
  });

  it("does not replace a newer signed-in account with a late Microsoft exchange", async () => {
    const entered = deferred<void>();
    const exchanged = deferred<FirebaseAuthUser>();
    const store = memoryStore();
    const newer = { ...user, uid: "newer", refreshToken: "newer-refresh" };
    const accounts = createFirebaseAccountService({
      store,
      auth: authPort({
        async signInWithOAuthCallback() {
          entered.resolve();
          return exchanged.promise;
        },
        async signInWithEmailAndPassword() {
          return newer;
        },
      }),
      captureGoogleRedirect: async () =>
        new URL(`${googleAuthContinueUrl()}?state=state-test&code=old`),
    });
    const first = accounts.signInMicrosoft();
    await entered.promise;
    await accounts.signOut();
    await accounts.signInEmail("newer@example.com", "password");
    exchanged.resolve(user);
    expect(await first).toEqual({ signedIn: false });
    expect(await store.read()).toBe("newer-refresh");
    expect(accounts.uid()).toBe("newer");
  });
});

function deferred<T>() {
  let resolve: (value: T) => void = () => {
    throw new Error("deferred was not initialized");
  };
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function pendingRecord(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    version: 1,
    providerId: "microsoft.com",
    sessionId: "session-ms",
    continueUri: googleAuthContinueUrl(),
    state: "state-test",
    createdAt: 1_000,
    expiresAt: 121_000,
    ...overrides,
  });
}

function controlledClock(initial = 1_000) {
  let now = initial;
  const scheduled = new Set<{ callback: () => void; at: number }>();
  const delays: number[] = [];
  return {
    now: () => now,
    schedule(callback: () => void, delayMs: number) {
      delays.push(delayMs);
      const task = { callback, at: now + delayMs };
      scheduled.add(task);
      return () => {
        scheduled.delete(task);
      };
    },
    advance(ms: number) {
      now += ms;
      for (const task of scheduled)
        if (task.at <= now) {
          scheduled.delete(task);
          task.callback();
        }
    },
    active: () => scheduled.size,
    delays,
  } satisfies AccountSignInClock & {
    advance(ms: number): void;
    active(): number;
    delays: number[];
  };
}

function memoryStore(initial: string | null = null): AccountCredentialStore {
  let value = initial;
  return {
    async read() {
      return value;
    },
    async write(next) {
      value = next;
    },
    async clear() {
      value = null;
    },
  };
}

function authPort(overrides: Partial<FirebaseAuthSdk> = {}): FirebaseAuthSdk {
  return {
    async signInWithEmailAndPassword() {
      return user;
    },
    async createUserWithEmailAndPassword() {
      return user;
    },
    async createOAuthAuthUri() {
      return {
        authUri: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?state=state-test",
        sessionId: "session-ms",
        state: "state-test",
      };
    },
    async signInWithOAuthCallback() {
      return user;
    },
    async restoreWithRefreshToken() {
      return user;
    },
    ...overrides,
  };
}
