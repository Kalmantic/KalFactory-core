import { describe, expect, it, vi } from "vitest";

import { createFirebaseAccountService } from "./firebase-account-service.js";
import { AccountServiceError } from "./account-session.js";
import { googleAuthContinueUrl } from "./google-sign-in-callback.js";
import type { FirebaseAuthSdk, FirebaseAuthUser } from "./firebase-auth-sdk.js";

describe("Firebase account service", () => {
  it("signs in with email and returns a snapshot without tokens or uid", async () => {
    const store = memoryStore();
    const auth = fakeAuthSdk({
      user: {
        uid: "uid_1",
        email: "kashi@example.com",
        displayName: "Kashi",
        refreshToken: "refresh-1",
        idToken: "id-1",
      },
    });
    const accounts = createFirebaseAccountService({ store, auth });
    const snapshot = await accounts.signInEmail("kashi@example.com", "secret-password");
    expect(snapshot).toEqual({
      signedIn: true,
      displayName: "Kashi",
      email: "kashi@example.com",
    });
    expect(JSON.stringify(snapshot)).not.toContain("refresh-1");
    expect(JSON.stringify(snapshot)).not.toContain("uid_1");
    expect(await store.read()).toBe("refresh-1");
    expect(auth.signInWithEmailAndPassword).toHaveBeenCalledWith(
      "kashi@example.com",
      "secret-password",
    );
  });

  it("maps invalid credentials from the Auth SDK", async () => {
    const auth = fakeAuthSdk();
    auth.signInWithEmailAndPassword.mockRejectedValue(
      new AccountServiceError("invalid_credentials", "Email or password is wrong"),
    );
    const accounts = createFirebaseAccountService({ store: memoryStore(), auth });
    await expect(accounts.signInEmail("a@b.c", "nope")).rejects.toMatchObject({
      code: "invalid_credentials",
    });
  });

  it("signs out without calling provider logout", async () => {
    const store = memoryStore();
    await store.write("refresh-1");
    const auth = fakeAuthSdk();
    const accounts = createFirebaseAccountService({ store, auth });
    expect(await accounts.signOut()).toEqual({ signedIn: false });
    expect(await store.read()).toBeNull();
    expect(auth.signInWithEmailAndPassword).not.toHaveBeenCalled();
    expect(auth.restoreWithRefreshToken).not.toHaveBeenCalled();
  });

  it("completes Google factory-page callback then signInWithOAuthCallback", async () => {
    const store = memoryStore();
    const sessionIdStore = memoryStore();
    const redirected = new URL(`${googleAuthContinueUrl()}?state=state-test&code=google-code`);
    const captureGoogleRedirect = vi.fn(async () => {
      expect(JSON.parse((await sessionIdStore.read()) ?? "null")).toMatchObject({
        version: 1,
        providerId: "google.com",
        sessionId: "sid-g",
      });
      return redirected;
    });
    const auth = fakeAuthSdk({
      authUri: "https://accounts.google.com/o/oauth2/auth?state=state-test",
      sessionId: "sid-g",
      user: {
        uid: "uid_g",
        email: "kashi@gmail.com",
        displayName: "Kashi",
        refreshToken: "refresh-g",
        idToken: "id-g",
      },
    });
    const accounts = createFirebaseAccountService({
      store,
      auth,
      captureGoogleRedirect,
      sessionIdStore,
    });
    const snapshot = await accounts.signInGoogle();
    expect(auth.createOAuthAuthUri).toHaveBeenCalledWith({
      providerId: "google.com",
      continueUri: googleAuthContinueUrl(),
    });
    expect(captureGoogleRedirect).toHaveBeenCalledWith(
      "https://accounts.google.com/o/oauth2/auth?state=state-test",
      expect.any(AbortSignal),
    );
    expect(auth.signInWithOAuthCallback).toHaveBeenCalledWith({
      providerId: "google.com",
      requestUri: redirected.href,
      sessionId: "sid-g",
    });
    expect(snapshot).toEqual({
      signedIn: true,
      displayName: "Kashi",
      email: "kashi@gmail.com",
    });
    expect(await sessionIdStore.read()).toBeNull();
  });

  it("completes a cold-start Google return with the stored session id", async () => {
    const sessionIdStore = memoryStore();
    const createdAt = Date.now();
    await sessionIdStore.write(
      JSON.stringify({
        version: 1,
        providerId: "google.com",
        sessionId: "sid-cold",
        continueUri: googleAuthContinueUrl(),
        state: "state-test",
        createdAt,
        expiresAt: createdAt + 120_000,
      }),
    );
    const requestUri = new URL(`${googleAuthContinueUrl()}?state=state-test&code=cold-code`);
    const auth = fakeAuthSdk({
      user: {
        uid: "uid_c",
        email: "kashi@gmail.com",
        displayName: "Kashi",
        refreshToken: "refresh-c",
        idToken: "id-c",
      },
    });
    const accounts = createFirebaseAccountService({
      store: memoryStore(),
      auth,
      sessionIdStore,
    });
    await expect(accounts.completeAuthReturn(requestUri)).resolves.toEqual({
      signedIn: true,
      displayName: "Kashi",
      email: "kashi@gmail.com",
    });
    expect(auth.signInWithOAuthCallback).toHaveBeenCalledWith({
      providerId: "google.com",
      requestUri: requestUri.href,
      sessionId: "sid-cold",
    });
    expect(await sessionIdStore.read()).toBeNull();
  });

  it("fails a Google return when no session id was stored", async () => {
    const accounts = createFirebaseAccountService({
      store: memoryStore(),
      auth: fakeAuthSdk(),
      sessionIdStore: memoryStore(),
    });
    await expect(
      accounts.completeAuthReturn(new URL(`${googleAuthContinueUrl()}?state=state-test&code=x`)),
    ).rejects.toMatchObject({ code: "sign_in_expired" });
  });

  it("rejects overlapping Google sign-ins without replacing the active callback", async () => {
    const auth = fakeAuthSdk({
      authUri: "https://accounts.google.com/auth?state=state-test",
      user: {
        uid: "google-user",
        email: null,
        displayName: null,
        refreshToken: "refresh",
        idToken: "id",
      },
    });
    let complete!: (url: URL) => void;
    const capture = vi.fn(
      () =>
        new Promise<URL>((resolve) => {
          complete = resolve;
        }),
    );
    const accounts = createFirebaseAccountService({
      store: memoryStore(),
      auth,
      captureGoogleRedirect: capture,
    });
    const first = accounts.signInGoogle();
    await vi.waitFor(() => expect(capture).toHaveBeenCalledOnce());
    await expect(accounts.signInGoogle()).rejects.toMatchObject({ code: "unavailable" });
    expect(capture).toHaveBeenCalledOnce();
    complete(new URL(`${googleAuthContinueUrl()}?state=state-test&code=one`));
    expect(await first).toMatchObject({ signedIn: true });
  });

  it("cancels Google sign-in on sign-out and ignores its late return", async () => {
    const auth = fakeAuthSdk({ authUri: "https://accounts.google.com/auth?state=state-test" });
    const sessionIdStore = memoryStore();
    let complete!: (url: URL) => void;
    const capture = vi.fn(
      (_uri: string, _signal: AbortSignal) =>
        new Promise<URL>((resolve) => {
          complete = resolve;
        }),
    );
    const accounts = createFirebaseAccountService({
      store: memoryStore(),
      sessionIdStore,
      auth,
      captureGoogleRedirect: capture,
    });
    const first = accounts.signInGoogle();
    await vi.waitFor(() => expect(capture).toHaveBeenCalledOnce());
    await accounts.signOut();
    expect(capture.mock.calls[0][1].aborted).toBe(true);
    complete(new URL(`${googleAuthContinueUrl()}?state=state-test&code=late`));
    expect(await first).toEqual({ signedIn: false });
    expect(auth.signInWithOAuthCallback).not.toHaveBeenCalled();
    expect(await sessionIdStore.read()).toBeNull();
  });

  it("fails closed when Google returns the handler without a code", async () => {
    const auth = fakeAuthSdk({
      authUri: "https://accounts.google.com/o/oauth2/auth?state=state-test",
    });
    const accounts = createFirebaseAccountService({
      store: memoryStore(),
      auth,
      captureGoogleRedirect: async () => new URL(googleAuthContinueUrl()),
    });
    await expect(accounts.signInGoogle()).rejects.toBeInstanceOf(AccountServiceError);
    expect(auth.signInWithOAuthCallback).not.toHaveBeenCalled();
  });

  it("fails closed when Google returns an error on the handler", async () => {
    const auth = fakeAuthSdk({
      authUri: "https://accounts.google.com/o/oauth2/auth?state=state-test",
    });
    const accounts = createFirebaseAccountService({
      store: memoryStore(),
      auth,
      captureGoogleRedirect: async () =>
        new URL(`${googleAuthContinueUrl()}?state=state-test&error=access_denied`),
    });
    await expect(accounts.signInGoogle()).rejects.toMatchObject({ code: "google_cancelled" });
    expect(auth.signInWithOAuthCallback).not.toHaveBeenCalled();
  });

  it("restores a session from the stored refresh token", async () => {
    const store = memoryStore();
    await store.write("refresh-1");
    const auth = fakeAuthSdk({
      restored: {
        uid: "uid_1",
        email: "kashi@example.com",
        displayName: "Kashi",
        refreshToken: "refresh-1",
        idToken: "id-1",
      },
    });
    const accounts = createFirebaseAccountService({ store, auth });
    expect(await accounts.snapshot()).toEqual({
      signedIn: true,
      displayName: "Kashi",
      email: "kashi@example.com",
    });
    expect(accounts.uid()).toBe("uid_1");
  });

  it("refreshes update authorization and persists rotation without exposing tokens in snapshots", async () => {
    const store = memoryStore();
    await store.write("old-refresh");
    const auth = fakeAuthSdk();
    auth.restoreWithRefreshToken
      .mockResolvedValueOnce({
        uid: "user",
        email: null,
        displayName: null,
        refreshToken: "rotated-1",
        idToken: "id-1",
      })
      .mockResolvedValueOnce({
        uid: "user",
        email: null,
        displayName: null,
        refreshToken: "rotated-2",
        idToken: "id-2",
      });
    const accounts = createFirebaseAccountService({ store, auth });
    expect(await accounts.updateAuthorization()).toEqual({ uid: "user", idToken: "id-1" });
    expect(await store.read()).toBe("rotated-1");
    expect(await accounts.snapshot()).toEqual({ signedIn: true, email: null, displayName: null });
    expect(await accounts.updateAuthorization()).toEqual({ uid: "user", idToken: "id-2" });
    expect(auth.restoreWithRefreshToken.mock.calls).toEqual([["old-refresh"], ["rotated-1"]]);
    expect(await store.read()).toBe("rotated-2");
  });

  it("does not authorize a signed-out user or call Firebase without a credential", async () => {
    const auth = fakeAuthSdk();
    const accounts = createFirebaseAccountService({ store: memoryStore(), auth });
    expect(await accounts.updateAuthorization()).toBeNull();
    expect(auth.restoreWithRefreshToken).not.toHaveBeenCalled();
  });

  it("does not refresh the previous account during an account switch", async () => {
    const userA = {
      uid: "a",
      email: null,
      displayName: null,
      refreshToken: "refresh-a",
      idToken: "id-a",
    };
    const userB = { ...userA, uid: "b", refreshToken: "refresh-b", idToken: "id-b" };
    const auth = fakeAuthSdk({ user: userA, restored: userB });
    const store = memoryStore();
    const accounts = createFirebaseAccountService({ store, auth });
    await accounts.signInEmail("a@example.com", "password");
    let complete!: (user: FirebaseAuthUser) => void;
    auth.signInWithEmailAndPassword.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    const switchAccount = accounts.signInEmail("b@example.com", "password");
    expect(accounts.uid()).toBeNull();
    expect(await accounts.updateAuthorization()).toBeNull();
    expect(auth.restoreWithRefreshToken).not.toHaveBeenCalled();
    complete(userB);
    await switchAccount;
    expect(await accounts.updateAuthorization()).toEqual({ uid: "b", idToken: "id-b" });
    expect(auth.restoreWithRefreshToken).toHaveBeenCalledWith("refresh-b");
  });

  it("shares one rotating refresh transaction between cold restore and update checks", async () => {
    const store = memoryStore();
    await store.write("old-refresh");
    const auth = fakeAuthSdk();
    let complete!: (user: FirebaseAuthUser) => void;
    auth.restoreWithRefreshToken.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    const accounts = createFirebaseAccountService({ store, auth });
    const snapshot = accounts.snapshot();
    const authorization = accounts.updateAuthorization();
    const secondAuthorization = accounts.updateAuthorization();
    await vi.waitFor(() => expect(auth.restoreWithRefreshToken).toHaveBeenCalledOnce());
    complete({
      uid: "user",
      email: null,
      displayName: null,
      refreshToken: "rotated",
      idToken: "id",
    });
    expect(await snapshot).toEqual({ signedIn: true, email: null, displayName: null });
    expect(await authorization).toEqual({ uid: "user", idToken: "id" });
    expect(await secondAuthorization).toEqual({ uid: "user", idToken: "id" });
    expect(auth.restoreWithRefreshToken).toHaveBeenCalledOnce();
    expect(await store.read()).toBe("rotated");
  });

  it("forgets invalid credentials but preserves them on transient refresh failure", async () => {
    const store = memoryStore();
    await store.write("retryable-refresh");
    const auth = fakeAuthSdk();
    const accounts = createFirebaseAccountService({ store, auth });
    auth.restoreWithRefreshToken.mockRejectedValueOnce(
      new AccountServiceError("unavailable", "Account service is unavailable"),
    );
    await expect(accounts.updateAuthorization()).rejects.toMatchObject({ code: "unavailable" });
    expect(await store.read()).toBe("retryable-refresh");
    expect(await accounts.updateAuthorization()).toBeNull();
    expect(await store.read()).toBeNull();
  });

  it("reports definite account transitions for the daemon owner, not network failures", async () => {
    const store = memoryStore();
    await store.write("refresh-1");
    const auth = fakeAuthSdk({
      restored: {
        uid: "uid_1",
        email: "kashi@example.com",
        displayName: "Kashi",
        refreshToken: "refresh-2",
        idToken: "id-1",
      },
    });
    const transitions: unknown[] = [];
    const accounts = createFirebaseAccountService({
      store,
      auth,
      onSessionChanged: (owner) => transitions.push(owner),
    });
    auth.restoreWithRefreshToken.mockRejectedValueOnce(
      new AccountServiceError("unavailable", "Account service is unavailable"),
    );
    await accounts.snapshot();
    expect(transitions).toEqual([]);
    await accounts.snapshot();
    await accounts.snapshot();
    expect(transitions).toEqual([{ uid: "uid_1", email: "kashi@example.com" }]);
    await accounts.signOut();
    expect(transitions).toEqual([{ uid: "uid_1", email: "kashi@example.com" }, null]);
  });

  it("reports a signed-out start once, so the daemon owner can be cleared", async () => {
    const transitions: unknown[] = [];
    const accounts = createFirebaseAccountService({
      store: memoryStore(),
      auth: fakeAuthSdk(),
      onSessionChanged: (owner) => transitions.push(owner),
    });
    await accounts.snapshot();
    await accounts.snapshot();
    expect(transitions).toEqual([null]);
  });

  it("does not resurrect an update session when sign-out wins a refresh race", async () => {
    const store = memoryStore();
    await store.write("refresh");
    const auth = fakeAuthSdk();
    let complete!: (value: FirebaseAuthUser) => void;
    auth.restoreWithRefreshToken.mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    const accounts = createFirebaseAccountService({ store, auth });
    const pending = accounts.updateAuthorization();
    await vi.waitFor(() => expect(auth.restoreWithRefreshToken).toHaveBeenCalledOnce());
    await accounts.signOut();
    complete({
      uid: "user",
      email: null,
      displayName: null,
      refreshToken: "late-refresh",
      idToken: "late-id",
    });
    expect(await pending).toBeNull();
    expect(await store.read()).toBeNull();
    expect(await accounts.snapshot()).toEqual({ signedIn: false });
  });

  it("invalidates an update authorization lease after an account transition", async () => {
    const userA = {
      uid: "a",
      email: null,
      displayName: null,
      refreshToken: "refresh-a",
      idToken: "id-a",
    };
    const userB = { ...userA, uid: "b", refreshToken: "refresh-b", idToken: "id-b" };
    const auth = fakeAuthSdk({ user: userA, restored: userA });
    const accounts = createFirebaseAccountService({ store: memoryStore(), auth });
    await accounts.signInEmail("a@example.com", "password");

    const lease = await (
      accounts as typeof accounts & {
        updateAuthorizationLease(): Promise<{
          uid: string;
          idToken: string;
          signal: AbortSignal;
          isCurrent(): boolean;
        } | null>;
      }
    ).updateAuthorizationLease();
    expect(lease?.uid).toBe("a");
    expect(lease?.isCurrent()).toBe(true);
    expect(lease?.signal.aborted).toBe(false);

    auth.signInWithEmailAndPassword.mockResolvedValueOnce(userB);
    await accounts.signInEmail("b@example.com", "password");

    expect(lease?.isCurrent()).toBe(false);
    expect(lease?.signal.aborted).toBe(true);
  });
});

function memoryStore() {
  let value: string | null = null;
  return {
    async read() {
      return value;
    },
    async write(next: string) {
      value = next;
    },
    async clear() {
      value = null;
    },
  };
}

function fakeAuthSdk(input?: {
  user?: FirebaseAuthUser;
  restored?: FirebaseAuthUser | null;
  authUri?: string;
  sessionId?: string;
}): FirebaseAuthSdk & {
  signInWithEmailAndPassword: ReturnType<typeof vi.fn>;
  createUserWithEmailAndPassword: ReturnType<typeof vi.fn>;
  signInWithOAuthCallback: ReturnType<typeof vi.fn>;
  restoreWithRefreshToken: ReturnType<typeof vi.fn>;
  createOAuthAuthUri: ReturnType<typeof vi.fn>;
} {
  const user = input?.user;
  const requireUser = async () => {
    if (!user) throw new Error("no user");
    return user;
  };
  return {
    signInWithEmailAndPassword: vi.fn(requireUser),
    createUserWithEmailAndPassword: vi.fn(requireUser),
    signInWithOAuthCallback: vi.fn(requireUser),
    restoreWithRefreshToken: vi.fn(async () => input?.restored ?? null),
    createOAuthAuthUri: vi.fn(async () => {
      if (!input?.authUri) throw new Error("no auth uri");
      return { authUri: input.authUri, sessionId: input.sessionId ?? "sid-g", state: "state-test" };
    }),
  };
}
