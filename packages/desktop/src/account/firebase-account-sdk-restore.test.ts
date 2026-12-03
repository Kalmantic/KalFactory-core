import { describe, expect, it } from "vitest";
import {
  createFirebaseAccountService,
  type AccountCredentialStore,
} from "./firebase-account-service.js";
import { createFirebaseAuthSdk } from "./firebase-auth-sdk.js";
import { googleAuthContinueUrl } from "./google-sign-in-callback.js";

describe("account service with the Firebase REST adapter", () => {
  it("persists a Microsoft-origin account, restores through a fresh adapter, and revokes it on sign-out", async () => {
    const refresh = memoryStore(null);
    const pending = memoryStore(null);
    const callback = `${googleAuthContinueUrl()}?state=synthetic-state&code=synthetic-code`;
    const firstHttp = responseSequence([
      {
        origin: "https://identitytoolkit.googleapis.com",
        path: "/v1/accounts:createAuthUri",
        body: { providerId: "microsoft.com", continueUri: googleAuthContinueUrl() },
        response: {
          authUri: "https://login.microsoftonline.com/authorize?state=synthetic-state",
          sessionId: "synthetic-session",
        },
      },
      {
        origin: "https://identitytoolkit.googleapis.com",
        path: "/v1/accounts:signInWithIdp",
        body: { requestUri: callback, sessionId: "synthetic-session", returnSecureToken: true },
        response: {
          providerId: "microsoft.com",
          localId: "synthetic-user",
          refreshToken: "synthetic-refresh-one",
          idToken: "synthetic-id-one",
          email: "person@example.invalid",
          displayName: "Synthetic Person",
        },
      },
    ]);
    const first = createFirebaseAccountService({
      store: refresh.port,
      sessionIdStore: pending.port,
      auth: createFirebaseAuthSdk({ fetch: firstHttp.fetch }),
      captureGoogleRedirect: async (uri) => {
        expect(uri).toBe("https://login.microsoftonline.com/authorize?state=synthetic-state");
        return new URL(callback);
      },
    });
    expect(await first.signInMicrosoft()).toEqual({
      signedIn: true,
      email: "person@example.invalid",
      displayName: "Synthetic Person",
    });
    expect(firstHttp.paths()).toEqual(["/v1/accounts:createAuthUri", "/v1/accounts:signInWithIdp"]);
    expect(refresh.value()).toBe("synthetic-refresh-one");
    expect(pending.value()).toBeNull();

    const secondHttp = responseSequence([
      {
        origin: "https://securetoken.googleapis.com",
        path: "/v1/token",
        body: "grant_type=refresh_token&refresh_token=synthetic-refresh-one",
        response: {
          user_id: "synthetic-user",
          refresh_token: "synthetic-refresh-two",
          id_token: "synthetic-id-two",
        },
      },
      {
        origin: "https://identitytoolkit.googleapis.com",
        path: "/v1/accounts:lookup",
        body: { idToken: "synthetic-id-two" },
        response: { users: [{ email: "person@example.invalid", displayName: "Restored Person" }] },
      },
    ]);
    const second = createFirebaseAccountService({
      store: refresh.port,
      sessionIdStore: pending.port,
      auth: createFirebaseAuthSdk({ fetch: secondHttp.fetch }),
    });
    const lease = await second.updateAuthorizationLease();
    expect(lease).toMatchObject({ uid: "synthetic-user", idToken: "synthetic-id-two" });
    expect(lease?.isCurrent()).toBe(true);
    expect(await second.snapshot()).toEqual({
      signedIn: true,
      email: "person@example.invalid",
      displayName: "Restored Person",
    });
    expect(refresh.value()).toBe("synthetic-refresh-two");
    expect(secondHttp.paths()).toEqual(["/v1/token", "/v1/accounts:lookup"]);

    expect(await second.signOut()).toEqual({ signedIn: false });
    expect(lease?.signal.aborted).toBe(true);
    expect(lease?.isCurrent()).toBe(false);
    expect(refresh.value()).toBeNull();
    expect(pending.value()).toBeNull();
    const thirdHttp = responseSequence([]);
    const third = createFirebaseAccountService({
      store: refresh.port,
      auth: createFirebaseAuthSdk({ fetch: thirdHttp.fetch }),
    });
    expect(await third.snapshot()).toEqual({ signedIn: false });
    expect(await third.updateAuthorizationLease()).toBeNull();
    expect(thirdHttp.paths()).toEqual([]);
    expect(refresh.writes).toEqual(["synthetic-refresh-one", "synthetic-refresh-two"]);
    expect(refresh.clears()).toBe(1);
  });

  it("does not publish or delete credentials when a successful refresh response has a malformed UID", async () => {
    const refresh = memoryStore("synthetic-saved-refresh");
    const http = responseSequence([
      {
        origin: "https://securetoken.googleapis.com",
        path: "/v1/token",
        body: "grant_type=refresh_token&refresh_token=synthetic-saved-refresh",
        response: { user_id: 17, refresh_token: "synthetic-rotation", id_token: "synthetic-id" },
      },
    ]);
    const accounts = createFirebaseAccountService({
      store: refresh.port,
      auth: createFirebaseAuthSdk({ fetch: http.fetch }),
    });
    const snapshot = accounts.snapshot();
    const lease = accounts.updateAuthorizationLease();
    const rejected = expect(lease).rejects.toMatchObject({ code: "unavailable" });
    try {
      expect(await snapshot).toEqual({ signedIn: false });
      await rejected;
      expect(accounts.uid()).toBeNull();
      expect(refresh.value()).toBe("synthetic-saved-refresh");
      expect(refresh.writes).toEqual([]);
      expect(refresh.clears()).toBe(0);
      expect(http.paths()).toEqual(["/v1/token"]);
    } finally {
      await Promise.allSettled([snapshot, lease, rejected]);
    }
  });
});

function memoryStore(initial: string | null) {
  let saved = initial;
  let clearCount = 0;
  const writes: string[] = [];
  const port: AccountCredentialStore = {
    async read() {
      return saved;
    },
    async write(value) {
      writes.push(value);
      saved = value;
    },
    async clear() {
      clearCount++;
      saved = null;
    },
  };
  return { port, writes, value: () => saved, clears: () => clearCount };
}

interface HttpStep {
  origin: string;
  path: string;
  body: string | Record<string, unknown>;
  response: unknown;
}

function responseSequence(steps: readonly HttpStep[]) {
  const requests: string[] = [];
  const fetchPort: typeof fetch = async (uri, init) => {
    const step = steps[requests.length];
    const requestUri = String(uri);
    requests.push(requestUri);
    if (!step) {
      throw new Error("Unexpected HTTP port admission");
    }
    const url = new URL(requestUri);
    expect(url.origin).toBe(step.origin);
    expect(url.pathname).toBe(step.path);
    expect(init?.method).toBe("POST");
    const body = String(init?.body);
    expect(typeof step.body === "string" ? body : JSON.parse(body)).toEqual(step.body);
    return new Response(JSON.stringify(step.response), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  return { fetch: fetchPort, paths: () => requests.map((uri) => new URL(uri).pathname) };
}
