import { describe, expect, it, vi } from "vitest";
import { createFirebaseAuthSdk } from "./firebase-auth-sdk.js";
import { googleAuthContinueUrl } from "./google-sign-in-callback.js";
import { AccountServiceError } from "./account-session.js";

describe("Firebase auth SDK Google REST", () => {
  it("rejects initiation without one trusted OAuth state", async () => {
    const auth = createFirebaseAuthSdk({
      fetch: async () =>
        jsonResponse({ authUri: "https://login.microsoftonline.com/authorize", sessionId: "sid" }),
    });
    await expect(
      auth.createOAuthAuthUri({
        providerId: "microsoft.com",
        continueUri: googleAuthContinueUrl(),
      }),
    ).rejects.toMatchObject({ code: "microsoft_unavailable" });
  });
  it("starts Microsoft using Firebase defaults without Google-specific scope or authType", async () => {
    const fetchImpl: typeof fetch = async (_url, init) => {
      expect(JSON.parse(String(init?.body))).toEqual({
        providerId: "microsoft.com",
        continueUri: googleAuthContinueUrl(),
      });
      return jsonResponse({
        authUri: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?state=state-ms",
        sessionId: "sid-ms",
      });
    };
    const auth = createFirebaseAuthSdk({ fetch: fetchImpl });
    await expect(
      auth.createOAuthAuthUri({
        providerId: "microsoft.com",
        continueUri: googleAuthContinueUrl(),
      }),
    ).resolves.toEqual({
      authUri: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?state=state-ms",
      sessionId: "sid-ms",
      state: "state-ms",
    });
  });
  it("rejects a different Firebase provider before returning Microsoft credentials", async () => {
    const auth = createFirebaseAuthSdk({
      fetch: async () =>
        jsonResponse({
          providerId: "google.com",
          localId: "user",
          refreshToken: "refresh",
          idToken: "id",
        }),
    });
    await expect(
      auth.signInWithOAuthCallback({
        providerId: "microsoft.com",
        requestUri: `${googleAuthContinueUrl()}?code=ms`,
        sessionId: "ms-session",
      }),
    ).rejects.toMatchObject({ code: "microsoft_unavailable" });
  });
  it("asks Google to return to factory.openfactoryai.co", async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { continueUri?: string };
      expect(JSON.parse(String(init?.body))).toEqual({
        providerId: "google.com",
        continueUri: googleAuthContinueUrl(),
        oauthScope: "profile email",
        authType: "signIn",
      });
      expect(body.continueUri).toBe(googleAuthContinueUrl());
      return jsonResponse({
        authUri: "https://accounts.google.com/o/oauth2/auth?state=state-google",
        sessionId: "sid",
      });
    });
    const auth = createFirebaseAuthSdk({ fetch: fetchImpl });
    await expect(
      auth.createOAuthAuthUri({ providerId: "google.com", continueUri: googleAuthContinueUrl() }),
    ).resolves.toEqual({
      authUri: "https://accounts.google.com/o/oauth2/auth?state=state-google",
      sessionId: "sid",
      state: "state-google",
    });
    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain("accounts:createAuthUri");
  });
  it.each([
    "EMAIL_EXISTS",
    "FEDERATED_USER_ID_ALREADY_LINKED",
    "ACCOUNT_EXISTS_WITH_DIFFERENT_CREDENTIAL",
  ])("refuses OAuth collision %s", async (message) => {
    const auth = createFirebaseAuthSdk({
      fetch: async () => jsonResponse({ error: { message } }, 400),
    });
    await expect(
      auth.signInWithOAuthCallback({
        providerId: "microsoft.com",
        requestUri: `${googleAuthContinueUrl()}?code=ms`,
        sessionId: "sid",
      }),
    ).rejects.toMatchObject({ code: "account_exists_with_different_credential" });
  });
  it("refuses HTTP200 needConfirmation even when credentials are present", async () => {
    const auth = createFirebaseAuthSdk({
      fetch: async () =>
        jsonResponse({
          needConfirmation: true,
          providerId: "microsoft.com",
          localId: "uid",
          refreshToken: "refresh",
          idToken: "id",
        }),
    });
    await expect(
      auth.signInWithOAuthCallback({
        providerId: "microsoft.com",
        requestUri: `${googleAuthContinueUrl()}?code=ms`,
        sessionId: "sid",
      }),
    ).rejects.toMatchObject({ code: "account_exists_with_different_credential" });
  });
  it.each(["?access_token=unused", "?code=one&access_token=unused", "?code=one#id_token=unused"])(
    "does not send Microsoft token-bearing callback %s to Firebase",
    async (query) => {
      let requests = 0;
      const auth = createFirebaseAuthSdk({
        fetch: async () => {
          requests += 1;
          throw new Error("No Microsoft token-only exchange permitted");
        },
      });
      await expect(
        auth.signInWithOAuthCallback({
          providerId: "microsoft.com",
          requestUri: `${googleAuthContinueUrl()}${query}`,
          sessionId: "sid",
        }),
      ).rejects.toMatchObject({ code: "microsoft_unavailable" });
      expect(requests).toBe(0);
    },
  );
  it("exchanges a Microsoft code using sessionId without a client secret or access token", async () => {
    const auth = createFirebaseAuthSdk({
      fetch: async (_url, init) => {
        expect(JSON.parse(String(init?.body))).toEqual({
          requestUri: `${googleAuthContinueUrl()}?code=ms`,
          sessionId: "sid",
          returnSecureToken: true,
        });
        return jsonResponse({
          providerId: "microsoft.com",
          localId: "uid",
          refreshToken: "refresh",
          idToken: "id",
        });
      },
    });
    await expect(
      auth.signInWithOAuthCallback({
        providerId: "microsoft.com",
        requestUri: `${googleAuthContinueUrl()}?code=ms`,
        sessionId: "sid",
      }),
    ).resolves.toEqual({
      uid: "uid",
      refreshToken: "refresh",
      idToken: "id",
      email: null,
      displayName: null,
    });
  });

  it("completes Google sign-in with the captured handler URL and session id", async () => {
    const requestUri = `${googleAuthContinueUrl()}?state=s&code=c`;
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(body).toEqual({
        requestUri,
        sessionId: "sid",
        returnSecureToken: true,
      });
      return jsonResponse({
        providerId: "google.com",
        localId: "uid_g",
        email: "kashi@gmail.com",
        displayName: "Kashi",
        refreshToken: "refresh-g",
        idToken: "id-g",
      });
    });
    const auth = createFirebaseAuthSdk({ fetch: fetchImpl });
    await expect(
      auth.signInWithOAuthCallback({ providerId: "google.com", requestUri, sessionId: "sid" }),
    ).resolves.toEqual({
      uid: "uid_g",
      email: "kashi@gmail.com",
      displayName: "Kashi",
      refreshToken: "refresh-g",
      idToken: "id-g",
    });
    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain("accounts:signInWithIdp");
  });

  it("fails closed when Identity Toolkit rejects the Google callback", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ error: { message: "INVALID_IDP_RESPONSE" } }, 400),
    );
    const auth = createFirebaseAuthSdk({ fetch: fetchImpl });
    await expect(
      auth.signInWithOAuthCallback({
        providerId: "google.com",
        requestUri: `${googleAuthContinueUrl()}?code=bad`,
        sessionId: "sid",
      }),
    ).rejects.toBeInstanceOf(AccountServiceError);
  });

  it("returns the refreshed ID token only to the main-process auth service", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ user_id: "uid", refresh_token: "rotated", id_token: "fresh-id" }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ users: [{ email: "user@example.com", displayName: "User" }] }),
      );
    const auth = createFirebaseAuthSdk({ fetch: fetchImpl });
    await expect(auth.restoreWithRefreshToken("old")).resolves.toEqual({
      uid: "uid",
      refreshToken: "rotated",
      idToken: "fresh-id",
      email: "user@example.com",
      displayName: "User",
    });
    expect(String(fetchImpl.mock.calls[0]?.[1].body)).toBe(
      "grant_type=refresh_token&refresh_token=old",
    );
    expect(JSON.parse(fetchImpl.mock.calls[1]?.[1].body)).toEqual({ idToken: "fresh-id" });
  });

  it("does not classify a temporary token service failure as a signed-out session", async () => {
    const auth = createFirebaseAuthSdk({ fetch: vi.fn(async () => jsonResponse({}, 503)) });
    await expect(auth.restoreWithRefreshToken("keep-me")).rejects.toMatchObject({
      code: "unavailable",
    });
  });

  it("rejects incomplete successful token responses", async () => {
    const auth = createFirebaseAuthSdk({
      fetch: vi.fn(async () => jsonResponse({ user_id: "uid", refresh_token: "rotated" })),
    });
    await expect(auth.restoreWithRefreshToken("old")).rejects.toMatchObject({
      code: "unavailable",
    });
  });

  it.each(["PERMISSION_DENIED", "PROJECT_NUMBER_MISMATCH", "API_KEY_INVALID", "QUOTA_EXCEEDED"])(
    "preserves credentials when the service rejects configuration: %s",
    async (message) => {
      const auth = createFirebaseAuthSdk({
        fetch: vi.fn(async () => jsonResponse({ error: { message } }, 403)),
      });
      await expect(auth.restoreWithRefreshToken("keep-me")).rejects.toMatchObject({
        code: "unavailable",
      });
    },
  );

  it.each(["TOKEN_EXPIRED", "INVALID_REFRESH_TOKEN", "USER_DISABLED", "USER_NOT_FOUND"])(
    "forgets a terminal credential failure: %s",
    async (message) => {
      const auth = createFirebaseAuthSdk({
        fetch: vi.fn(async () => jsonResponse({ error: { message } }, 400)),
      });
      expect(await auth.restoreWithRefreshToken("invalid")).toBeNull();
    },
  );
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
