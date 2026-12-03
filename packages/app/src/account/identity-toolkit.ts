export class WebAccountError extends Error {
  readonly name = "WebAccountError";
  constructor(
    readonly code: "google_unavailable" | "google_cancelled" | "unavailable",
    message: string,
  ) {
    super(message);
  }
}

export interface WebAccountUser {
  readonly uid: string;
  readonly email: string | null;
  readonly displayName: string | null;
  readonly refreshToken: string;
  readonly idToken: string;
}

export interface IdentityToolkit {
  createGoogleAuthUri(continueUri: string): Promise<{ authUri: string; sessionId: string }>;
  signInWithGoogleCallback(input: {
    requestUri: string;
    sessionId: string;
  }): Promise<WebAccountUser>;
  restoreWithRefreshToken(refreshToken: string): Promise<WebAccountUser | null>;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function createIdentityToolkit(input: {
  apiKey: string;
  fetch?: typeof globalThis.fetch;
}): IdentityToolkit {
  const fetchImpl = input.fetch ?? globalThis.fetch;
  const apiKey = input.apiKey;

  return {
    async createGoogleAuthUri(continueUri) {
      const response = await fetchImpl(
        `https://identitytoolkit.googleapis.com/v1/accounts:createAuthUri?key=${apiKey}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            providerId: "google.com",
            continueUri,
            oauthScope: "profile email",
            authType: "signIn",
          }),
          signal: AbortSignal.timeout(12_000),
        },
      );
      const json = (await response.json()) as {
        authUri?: string;
        sessionId?: string;
      };
      if (!response.ok || !json.authUri || !json.sessionId) {
        throw new WebAccountError("google_unavailable", "Google sign-in is unavailable");
      }
      return { authUri: json.authUri, sessionId: json.sessionId };
    },
    async signInWithGoogleCallback(callback) {
      const response = await fetchImpl(
        `https://identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=${apiKey}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            requestUri: callback.requestUri,
            sessionId: callback.sessionId,
            returnSecureToken: true,
          }),
          signal: AbortSignal.timeout(12_000),
        },
      );
      const json = (await response.json()) as {
        localId?: string;
        email?: string;
        displayName?: string;
        refreshToken?: string;
        idToken?: string;
      };
      if (!response.ok || !json.localId || !json.refreshToken || !json.idToken) {
        throw new WebAccountError("google_unavailable", "Google sign-in is unavailable");
      }
      return {
        uid: json.localId,
        email: stringOrNull(json.email),
        displayName: stringOrNull(json.displayName),
        refreshToken: json.refreshToken,
        idToken: json.idToken,
      };
    },
    async restoreWithRefreshToken(refreshToken) {
      const response = await fetchImpl(
        `https://securetoken.googleapis.com/v1/token?key=${apiKey}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }),
          signal: AbortSignal.timeout(12_000),
        },
      );
      if (!response.ok) {
        const failure = (await response.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        if (
          ["TOKEN_EXPIRED", "INVALID_REFRESH_TOKEN", "USER_DISABLED", "USER_NOT_FOUND"].includes(
            failure?.error?.message ?? "",
          )
        ) {
          return null;
        }
        throw new WebAccountError("unavailable", "Account service is unavailable");
      }
      const json = (await response.json()) as {
        user_id?: string;
        refresh_token?: string;
        id_token?: string;
      };
      if (!json.user_id || !json.refresh_token || !json.id_token) {
        throw new WebAccountError("unavailable", "Account session was incomplete");
      }
      const lookup = await fetchImpl(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${apiKey}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ idToken: json.id_token }),
          signal: AbortSignal.timeout(12_000),
        },
      );
      const body = lookup.ok
        ? ((await lookup.json()) as { users?: Array<Record<string, unknown>> })
        : null;
      const profile = body?.users?.[0];
      return {
        uid: json.user_id,
        email: stringOrNull(profile?.email),
        displayName: stringOrNull(profile?.displayName),
        refreshToken: json.refresh_token,
        idToken: json.id_token,
      };
    },
  };
}
