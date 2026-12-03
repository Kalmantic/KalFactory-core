import { initializeApp, getApps, type FirebaseApp } from "firebase/app";
import {
  createUserWithEmailAndPassword,
  getAuth,
  inMemoryPersistence,
  initializeAuth,
  signInWithEmailAndPassword,
  type Auth,
  type User,
} from "firebase/auth";
import { AccountServiceError } from "./account-session.js";
import { openFactoryFirebasePublicConfiguration } from "./firebase-public-configuration.js";
import { microsoftSignInCallbackHasCode, oauthStateFromUrl } from "./google-sign-in-callback.js";

export interface FirebaseAuthUser {
  readonly uid: string;
  readonly email: string | null;
  readonly displayName: string | null;
  readonly refreshToken: string;
  readonly idToken: string;
}

export type OAuthProviderId = "google.com" | "microsoft.com";

export interface OAuthAuthStart {
  readonly authUri: string;
  readonly sessionId: string;
  readonly state: string;
}

export interface OAuthAuthCallback {
  readonly providerId: OAuthProviderId;
  readonly requestUri: string;
  readonly sessionId: string;
}

export interface FirebaseAuthSdk {
  signInWithEmailAndPassword(email: string, password: string): Promise<FirebaseAuthUser>;
  createUserWithEmailAndPassword(email: string, password: string): Promise<FirebaseAuthUser>;
  signInWithOAuthCallback(input: OAuthAuthCallback): Promise<FirebaseAuthUser>;
  restoreWithRefreshToken(refreshToken: string): Promise<FirebaseAuthUser | null>;
  createOAuthAuthUri(input: {
    providerId: OAuthProviderId;
    continueUri: string;
  }): Promise<OAuthAuthStart>;
}

export function createFirebaseAuthSdk(input?: {
  fetch?: typeof globalThis.fetch;
}): FirebaseAuthSdk {
  const fetchImpl = input?.fetch ?? globalThis.fetch;
  const apiKey = openFactoryFirebasePublicConfiguration.apiKey;
  const auth = getMainAuth();

  return {
    async signInWithEmailAndPassword(email, password) {
      try {
        const credential = await signInWithEmailAndPassword(auth, email, password);
        return await userFromSdk(credential.user);
      } catch (error) {
        throw mapFirebaseError(error);
      }
    },
    async createUserWithEmailAndPassword(email, password) {
      try {
        const credential = await createUserWithEmailAndPassword(auth, email, password);
        return await userFromSdk(credential.user);
      } catch (error) {
        throw mapFirebaseError(error);
      }
    },
    async signInWithOAuthCallback(callback) {
      if (callback.providerId === "microsoft.com") {
        let uri: URL;
        try {
          uri = new URL(callback.requestUri);
        } catch {
          throw oauthUnavailable(callback.providerId);
        }
        if (!microsoftSignInCallbackHasCode(uri)) throw oauthUnavailable(callback.providerId);
      }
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
      const json: unknown = await response.json();
      const fields = objectFields(json);
      const failure = objectFields(fields.error);
      const collision =
        fields.needConfirmation === true ||
        [
          "EMAIL_EXISTS",
          "FEDERATED_USER_ID_ALREADY_LINKED",
          "ACCOUNT_EXISTS_WITH_DIFFERENT_CREDENTIAL",
        ].includes(String(failure.message).split(" : ")[0]);
      if (collision)
        throw new AccountServiceError(
          "account_exists_with_different_credential",
          "Use the original sign-in method for this account",
        );
      const localId = stringField(fields, "localId");
      const refreshToken = stringField(fields, "refreshToken");
      const idToken = stringField(fields, "idToken");
      if (
        !response.ok ||
        fields.providerId !== callback.providerId ||
        !localId ||
        !refreshToken ||
        !idToken
      ) {
        throw oauthUnavailable(callback.providerId);
      }
      return {
        uid: localId,
        email: stringField(fields, "email"),
        displayName: stringField(fields, "displayName"),
        refreshToken,
        idToken,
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
        // Project configuration, quota, and service errors also use 4xx. Only
        // terminal account/token errors authorize forgetting the saved login.
        if (
          ["TOKEN_EXPIRED", "INVALID_REFRESH_TOKEN", "USER_DISABLED", "USER_NOT_FOUND"].includes(
            failure?.error?.message ?? "",
          )
        )
          return null;
        throw new AccountServiceError("unavailable", "Account service is unavailable");
      }
      const fields = objectFields(await response.json());
      const uid = stringField(fields, "user_id");
      const rotatedRefreshToken = stringField(fields, "refresh_token");
      const idToken = stringField(fields, "id_token");
      if (!uid || !rotatedRefreshToken || !idToken) {
        throw new AccountServiceError("unavailable", "Account session was incomplete");
      }
      const lookup = await fetchImpl(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${apiKey}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ idToken }),
          signal: AbortSignal.timeout(12_000),
        },
      );
      const body = lookup.ok
        ? ((await lookup.json()) as { users?: Array<Record<string, unknown>> })
        : null;
      const profile = body?.users?.[0];
      return {
        uid,
        email: stringField(profile, "email"),
        displayName: stringField(profile, "displayName"),
        refreshToken: rotatedRefreshToken,
        idToken,
      };
    },
    async createOAuthAuthUri({ providerId, continueUri }) {
      const googleOptions =
        providerId === "google.com" ? { oauthScope: "profile email", authType: "signIn" } : {};
      const response = await fetchImpl(
        `https://identitytoolkit.googleapis.com/v1/accounts:createAuthUri?key=${apiKey}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            providerId,
            continueUri,
            ...googleOptions,
          }),
          signal: AbortSignal.timeout(12_000),
        },
      );
      const fields = objectFields(await response.json());
      const authUri = stringField(fields, "authUri");
      const sessionId = stringField(fields, "sessionId");
      if (!response.ok || !authUri || !sessionId) throw oauthUnavailable(providerId);
      let url: URL;
      try {
        url = new URL(authUri);
      } catch {
        throw oauthUnavailable(providerId);
      }
      const state = oauthStateFromUrl(url);
      if (url.protocol !== "https:" || !state) {
        throw oauthUnavailable(providerId);
      }
      return { authUri, sessionId, state };
    },
  };
}

function getMainAuth(): Auth {
  const app = getApps()[0] ?? initializeApp(openFactoryFirebasePublicConfiguration);
  return authForApp(app);
}

function authForApp(app: FirebaseApp): Auth {
  try {
    return initializeAuth(app, { persistence: inMemoryPersistence });
  } catch {
    return getAuth(app);
  }
}

async function userFromSdk(user: User): Promise<FirebaseAuthUser> {
  if (!user.refreshToken) {
    throw new AccountServiceError("unavailable", "Account session was incomplete");
  }
  return {
    uid: user.uid,
    email: user.email,
    displayName: user.displayName,
    refreshToken: user.refreshToken,
    idToken: await user.getIdToken(),
  };
}

function objectFields(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function oauthUnavailable(providerId: OAuthProviderId): AccountServiceError {
  return new AccountServiceError(
    providerId === "microsoft.com" ? "microsoft_unavailable" : "google_unavailable",
    "Account provider sign-in is unavailable",
  );
}

function stringField(value: Record<string, unknown> | undefined, key: string): string | null {
  const field = value?.[key];
  return typeof field === "string" && field.length > 0 ? field : null;
}

function mapFirebaseError(error: unknown): AccountServiceError {
  const code = typeof error === "object" && error && "code" in error ? String(error.code) : "";
  if (
    code === "auth/invalid-credential" ||
    code === "auth/user-not-found" ||
    code === "auth/wrong-password" ||
    code === "auth/invalid-login-credentials"
  ) {
    return new AccountServiceError("invalid_credentials", "Email or password is wrong");
  }
  if (code === "auth/invalid-email") {
    return new AccountServiceError("invalid_email", "Enter a valid email address");
  }
  if (code === "auth/weak-password") {
    return new AccountServiceError("weak_password", "Password must be at least 6 characters");
  }
  if (code === "auth/email-already-in-use") {
    return new AccountServiceError("email_in_use", "That email already has an account");
  }
  if (code.startsWith("auth/")) {
    return new AccountServiceError("unavailable", "Account service is unavailable");
  }
  if (error instanceof AccountServiceError) return error;
  return new AccountServiceError("unavailable", "Account service is unavailable");
}
