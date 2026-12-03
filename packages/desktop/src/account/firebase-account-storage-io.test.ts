import { describe, expect, it } from "vitest";
import { AccountServiceError } from "./account-session.js";
import {
  createFirebaseAccountService,
  type AccountCredentialStore,
} from "./firebase-account-service.js";
import type { FirebaseAuthSdk, FirebaseAuthUser } from "./firebase-auth-sdk.js";

const savedToken = "synthetic-saved-refresh";
const rotatedUser: FirebaseAuthUser = {
  uid: "synthetic-restored-user",
  email: "person@example.test",
  displayName: "Synthetic Restored Person",
  refreshToken: "synthetic-rotated-refresh",
  idToken: "synthetic-restored-id",
};
const restoredSnapshot = {
  signedIn: true,
  email: rotatedUser.email,
  displayName: rotatedUser.displayName,
};

describe("account restore persistence IO boundaries", () => {
  it("does not call auth or delete credentials after a read failure and permits a later read retry", async () => {
    let saved: string | null = savedToken;
    let reads = 0;
    let clears = 0;
    const writes: string[] = [];
    const restores: string[] = [];
    const accounts = createFirebaseAccountService({
      store: {
        async read() {
          reads++;
          if (reads === 1)
            throw new AccountServiceError("unavailable", "Synthetic storage read failure");
          return saved;
        },
        async write(token) {
          writes.push(token);
          saved = token;
        },
        async clear() {
          clears++;
          saved = null;
        },
      } satisfies AccountCredentialStore,
      auth: authPort(async (token) => {
        restores.push(token);
        return rotatedUser;
      }),
    });

    expect(await accounts.snapshot()).toEqual({ signedIn: false });
    expect(accounts.uid()).toBeNull();
    expect(reads).toBe(1);
    expect(restores).toEqual([]);
    expect(writes).toEqual([]);
    expect(clears).toBe(0);
    expect(saved).toBe(savedToken);

    expect(await accounts.snapshot()).toEqual(restoredSnapshot);
    expect(reads).toBe(2);
    expect(restores).toEqual([savedToken]);
    expect(writes).toEqual([rotatedUser.refreshToken]);
    expect(saved).toBe(rotatedUser.refreshToken);
    expect(clears).toBe(0);
  });

  it("does not publish a cold session or authorization lease when rotation persistence rejects", async () => {
    const writeFailure = new AccountServiceError("unavailable", "Synthetic storage write failure");
    const writeAttempts: string[] = [];
    const restores: string[] = [];
    let saved: string | null = savedToken;
    let clears = 0;
    const accounts = createFirebaseAccountService({
      store: {
        async read() {
          return saved;
        },
        async write(token) {
          writeAttempts.push(token);
          throw writeFailure;
        },
        async clear() {
          clears++;
          saved = null;
        },
      } satisfies AccountCredentialStore,
      auth: authPort(async (token) => {
        restores.push(token);
        return rotatedUser;
      }),
    });
    const snapshot = accounts.snapshot();
    const authorization = accounts.updateAuthorizationLease();
    // Attach the expected rejection before any await can release the cold transaction.
    const authorizationRejected = expect(authorization).rejects.toBe(writeFailure);
    try {
      expect(await snapshot).toEqual({ signedIn: false });
      await authorizationRejected;
      expect(accounts.uid()).toBeNull();
      expect(restores).toEqual([savedToken]);
      expect(writeAttempts).toEqual([rotatedUser.refreshToken]);
      expect(saved).toBe(savedToken);
      expect(clears).toBe(0);
    } finally {
      await Promise.allSettled([snapshot, authorization, authorizationRejected]);
    }
    // Preserving old bytes is not a claim that a server will accept an old rotated token.
  });

  it("clears after an already admitted write and prevents its late session publication on sign-out", async () => {
    const writeEntered = deferred<void>();
    const releaseWrite = deferred<void>();
    const order: string[] = [];
    const restores: string[] = [];
    const writes: string[] = [];
    let saved: string | null = savedToken;
    let clears = 0;
    const accounts = createFirebaseAccountService({
      store: {
        async read() {
          return saved;
        },
        async write(token) {
          writes.push(token);
          order.push("write:entered");
          writeEntered.resolve();
          await releaseWrite.promise;
          saved = token;
          order.push("write:committed");
        },
        async clear() {
          order.push("clear");
          clears++;
          saved = null;
        },
      } satisfies AccountCredentialStore,
      auth: authPort(async (token) => {
        restores.push(token);
        return rotatedUser;
      }),
    });
    const snapshot = accounts.snapshot();
    const authorization = accounts.updateAuthorizationLease();
    // Observe unexpected rejections immediately; retain the original promises for assertions.
    void authorization.catch(() => undefined);
    let signOut: ReturnType<typeof accounts.signOut> | undefined;
    try {
      await writeEntered.promise;
      expect(saved).toBe(savedToken);
      expect(writes).toEqual([rotatedUser.refreshToken]);
      expect(accounts.uid()).toBeNull();
      signOut = accounts.signOut();
      void signOut.catch(() => undefined);
      expect(accounts.uid()).toBeNull();
      releaseWrite.resolve();

      expect(await signOut).toEqual({ signedIn: false });
      expect(await snapshot).toEqual({ signedIn: false });
      expect(await authorization).toBeNull();
      expect(order).toEqual(["write:entered", "write:committed", "clear"]);
      expect(clears).toBe(1);
      expect(saved).toBeNull();
      expect(await accounts.snapshot()).toEqual({ signedIn: false });
      expect(accounts.uid()).toBeNull();
      expect(restores).toEqual([savedToken]);
      expect(writes).toEqual([rotatedUser.refreshToken]);
    } finally {
      releaseWrite.resolve();
      await Promise.allSettled([snapshot, authorization, ...(signOut ? [signOut] : [])]);
    }
  });
});

function authPort(
  restoreWithRefreshToken: FirebaseAuthSdk["restoreWithRefreshToken"],
): FirebaseAuthSdk {
  const unexpected = async (): Promise<never> => {
    throw new Error("Unexpected auth port admission");
  };
  return {
    signInWithEmailAndPassword: unexpected,
    createUserWithEmailAndPassword: unexpected,
    createOAuthAuthUri: unexpected,
    signInWithOAuthCallback: unexpected,
    restoreWithRefreshToken,
  };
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
