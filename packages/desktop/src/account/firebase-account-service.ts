import {
  AccountServiceError,
  snapshotFromSession,
  type AccountSession,
  type AccountSnapshot,
} from "./account-session.js";
import type { FirebaseAuthSdk, FirebaseAuthUser, OAuthProviderId } from "./firebase-auth-sdk.js";
import {
  googleAuthContinueUrl,
  googleSignInCallbackError,
  googleSignInCallbackHasCredential,
  microsoftSignInCallbackHasCode,
  oauthStateFromUrl,
} from "./google-sign-in-callback.js";

export interface AccountCredentialStore {
  read(): Promise<string | null>;
  write(refreshToken: string): Promise<void>;
  clear(): Promise<void>;
}

export interface AccountOwnerIdentity {
  readonly uid: string;
  readonly email: string | null;
}

/** Main-process-only authorization bound to one account-session generation. */
export interface UpdateAuthorizationLease {
  readonly uid: string;
  readonly idToken: string;
  readonly generation: number;
  readonly signal: AbortSignal;
  isCurrent(): boolean;
}

export interface FirebaseAccountService {
  snapshot(): Promise<AccountSnapshot>;
  signInEmail(email: string, password: string): Promise<AccountSnapshot>;
  signUpEmail(email: string, password: string): Promise<AccountSnapshot>;
  signInGoogle(): Promise<AccountSnapshot>;
  signInMicrosoft(): Promise<AccountSnapshot>;
  completeAuthReturn(requestUri: URL): Promise<AccountSnapshot>;
  signOut(): Promise<AccountSnapshot>;
  uid(): string | null;
  /** Main-process only. Never include update credentials in an IPC snapshot. */
  updateAuthorization(): Promise<{ uid: string; idToken: string } | null>;
  /** Main-process only. The lease is invalidated at the start of any account transition. */
  updateAuthorizationLease(): Promise<UpdateAuthorizationLease | null>;
}

const SIGN_IN_LIFETIME_MS = 120_000;

export interface AccountSignInClock {
  now(): number;
  schedule(callback: () => void, delayMs: number): () => void;
}

interface PendingSignIn {
  readonly version: 1;
  readonly providerId: OAuthProviderId;
  readonly sessionId: string;
  readonly continueUri: string;
  readonly state: string;
  readonly createdAt: number;
  readonly expiresAt: number;
}

export function createFirebaseAccountService(input: {
  store: AccountCredentialStore;
  auth: FirebaseAuthSdk;
  captureGoogleRedirect?: (authUri: string, signal: AbortSignal) => Promise<URL>;
  sessionIdStore?: AccountCredentialStore;
  clock?: AccountSignInClock;
  /**
   * A definite account transition: signed in, switched, signed out, or the
   * refresh token was revoked. A refresh that fails on the network is not one.
   */
  onSessionChanged?: (session: AccountOwnerIdentity | null) => void;
}): FirebaseAccountService {
  let session: AccountSession | null = null;
  let sessionReported = false;
  function setSession(next: AccountSession | null): void {
    const previous = session;
    session = next;
    if (sessionReported && previous?.uid === next?.uid && previous?.email === next?.email) return;
    sessionReported = true;
    input.onSessionChanged?.(next ? { uid: next.uid, email: next.email } : null);
  }
  let sessionEpoch = 0;
  let authorizationAbort = new AbortController();
  let authenticating = false;
  let oauthAbort: AbortController | null = null;
  let credentialTail: Promise<unknown> = Promise.resolve();
  let refreshTransaction: { epoch: number; promise: Promise<FirebaseAuthUser | null> } | null =
    null;
  const sessionIds = input.sessionIdStore ?? memoryCredentialStore();
  const clock = input.clock ?? {
    now: () => Date.now(),
    schedule(callback: () => void, delayMs: number) {
      const timer = setTimeout(callback, delayMs);
      return () => clearTimeout(timer);
    },
  };

  function storeCredential(token: string | null, epoch: number, guard?: () => void): Promise<void> {
    return queueCredentialOperation(epoch, async () => {
      guard?.();
      if (token === null) await input.store.clear();
      else await input.store.write(token);
    });
  }

  function queueCredentialOperation(epoch: number, operation: () => Promise<void>): Promise<void> {
    const next = credentialTail.then(async () => {
      if (epoch !== sessionEpoch) return undefined;
      await operation();
      return undefined;
    });
    credentialTail = next.catch(() => undefined);
    return next;
  }

  async function persist(
    user: FirebaseAuthUser,
    epoch: number,
    guard?: () => void,
  ): Promise<AccountSnapshot> {
    if (epoch !== sessionEpoch) return { signedIn: false };
    guard?.();
    await storeCredential(user.refreshToken, epoch, guard);
    if (epoch !== sessionEpoch) return { signedIn: false };
    // Admission is the deadline boundary; an admitted write must finish coherently.
    setSession({
      uid: user.uid,
      email: user.email,
      displayName: user.displayName,
      refreshToken: user.refreshToken,
    });
    return snapshotFromSession(session);
  }

  // Snapshot restoration and updater authorization share the whole refresh/rotation
  // transaction. Serializing only writes can race two rotating refresh tokens.
  async function refreshSession(): Promise<FirebaseAuthUser | null> {
    if (authenticating) return null;
    const epoch = sessionEpoch;
    if (refreshTransaction?.epoch === epoch) return refreshTransaction.promise;
    const promise = (async () => {
      await credentialTail;
      const refreshToken = session?.refreshToken ?? (await input.store.read());
      if (epoch !== sessionEpoch) return null;
      if (!refreshToken) {
        // No stored credential is a definite "signed out".
        setSession(null);
        return null;
      }
      const user = await input.auth.restoreWithRefreshToken(refreshToken);
      if (epoch !== sessionEpoch) return null;
      if (!user) {
        setSession(null);
        await storeCredential(null, epoch);
        return null;
      }
      if (!user.idToken || (session && session.uid !== user.uid)) {
        throw new AccountServiceError("unavailable", "Account session was incomplete");
      }
      const snapshot = await persist(user, epoch);
      return snapshot.signedIn ? user : null;
    })();
    refreshTransaction = { epoch, promise };
    try {
      return await promise;
    } finally {
      if (refreshTransaction?.promise === promise) refreshTransaction = null;
    }
  }

  function advanceSessionEpoch(): number {
    sessionEpoch += 1;
    authorizationAbort.abort();
    authorizationAbort = new AbortController();
    return sessionEpoch;
  }

  async function authenticate(
    operation: (epoch: number) => Promise<AccountSnapshot>,
  ): Promise<AccountSnapshot> {
    if (authenticating) {
      throw new AccountServiceError("unavailable", "Sign-in is already in progress");
    }
    const epoch = advanceSessionEpoch();
    authenticating = true;
    try {
      return await operation(epoch);
    } finally {
      if (epoch === sessionEpoch) authenticating = false;
    }
  }

  function assertValid(attempt: PendingSignIn): number {
    const now = clock.now();
    if (
      !Number.isFinite(attempt.createdAt) ||
      !Number.isFinite(attempt.expiresAt) ||
      attempt.expiresAt !== attempt.createdAt + SIGN_IN_LIFETIME_MS ||
      !attempt.state?.trim() ||
      !Number.isFinite(now) ||
      now < attempt.createdAt ||
      now >= attempt.expiresAt
    ) {
      throw new AccountServiceError("sign_in_expired", "Sign-in expired. Start sign-in again");
    }
    return attempt.expiresAt - now;
  }

  async function clearPending(attempt: PendingSignIn, epoch: number): Promise<void> {
    await queueCredentialOperation(epoch, async () => {
      if ((await sessionIds.read()) === JSON.stringify(attempt)) await sessionIds.clear();
    });
  }

  async function finishOAuth(
    redirected: URL,
    attempt: PendingSignIn,
    epoch: number,
  ): Promise<AccountSnapshot> {
    if (epoch !== sessionEpoch) return { signedIn: false };
    assertValid(attempt);
    const target = new URL(attempt.continueUri);
    if (
      redirected.origin !== target.origin ||
      redirected.pathname !== target.pathname ||
      redirected.username ||
      redirected.password ||
      oauthStateFromUrl(redirected) !== attempt.state
    ) {
      throw providerError(attempt.providerId, "unavailable");
    }
    const cancelled = googleSignInCallbackError(redirected);
    const missingCode =
      attempt.providerId === "microsoft.com"
        ? !microsoftSignInCallbackHasCode(redirected)
        : !googleSignInCallbackHasCredential(redirected);
    if (!cancelled && missingCode) {
      throw providerError(attempt.providerId, "unavailable");
    }
    // Validate transport/state before consuming; a stale callback cannot discard a newer attempt.
    await queueCredentialOperation(epoch, async () => {
      assertValid(attempt);
      if ((await sessionIds.read()) !== JSON.stringify(attempt)) {
        throw new AccountServiceError("sign_in_expired", "Sign-in expired. Start sign-in again");
      }
      assertValid(attempt);
      await sessionIds.clear();
    });
    if (epoch !== sessionEpoch) return { signedIn: false };
    assertValid(attempt);
    if (cancelled) throw providerError(attempt.providerId, "cancelled");
    return persist(
      await input.auth.signInWithOAuthCallback({
        providerId: attempt.providerId,
        requestUri: redirected.href,
        sessionId: attempt.sessionId,
      }),
      epoch,
      () => assertValid(attempt),
    );
  }

  async function signInOAuth(providerId: OAuthProviderId): Promise<AccountSnapshot> {
    return authenticate(async (epoch) => {
      const capture = input.captureGoogleRedirect;
      if (!capture) throw providerError(providerId, "unavailable");
      const createdAt = clock.now();
      const abort = new AbortController();
      oauthAbort = abort;
      let cancelTimer = () => {};
      let attempt: PendingSignIn | null = null;
      try {
        const started = await input.auth.createOAuthAuthUri({
          providerId,
          continueUri: googleAuthContinueUrl(),
        });
        if (epoch !== sessionEpoch) return { signedIn: false };
        attempt = {
          version: 1,
          providerId,
          sessionId: started.sessionId,
          continueUri: googleAuthContinueUrl(),
          state: started.state,
          createdAt,
          expiresAt: createdAt + SIGN_IN_LIFETIME_MS,
        };
        cancelTimer = clock.schedule(() => abort.abort(), assertValid(attempt));
        const pending = attempt;
        await queueCredentialOperation(epoch, async () => {
          assertValid(pending);
          await sessionIds.write(JSON.stringify(pending));
        });
        if (epoch !== sessionEpoch) return { signedIn: false };
        assertValid(attempt);
        const redirected = await capture(started.authUri, abort.signal);
        return await finishOAuth(redirected, attempt, epoch);
      } catch (error) {
        if (epoch !== sessionEpoch) return { signedIn: false };
        throw mapOAuthError(error, providerId);
      } finally {
        cancelTimer();
        if (oauthAbort === abort) oauthAbort = null;
        if (attempt) await clearPending(attempt, epoch);
      }
    });
  }

  async function updateAuthorizationLease(): Promise<UpdateAuthorizationLease | null> {
    const epoch = sessionEpoch;
    const user = await refreshSession();
    if (!user || epoch !== sessionEpoch || authenticating) return null;
    return {
      uid: user.uid,
      idToken: user.idToken,
      generation: epoch,
      signal: authorizationAbort.signal,
      isCurrent: () => epoch === sessionEpoch && !authenticating && session?.uid === user.uid,
    };
  }

  return {
    uid: () => (authenticating ? null : (session?.uid ?? null)),
    async snapshot() {
      try {
        if (authenticating) return { signedIn: false };
        if (!session) await refreshSession();
        return snapshotFromSession(authenticating ? null : session);
      } catch {
        return { signedIn: false };
      }
    },
    async signInEmail(email, password) {
      return authenticate(async (epoch) =>
        persist(await input.auth.signInWithEmailAndPassword(email, password), epoch),
      );
    },
    async signUpEmail(email, password) {
      return authenticate(async (epoch) =>
        persist(await input.auth.createUserWithEmailAndPassword(email, password), epoch),
      );
    },
    signInGoogle: () => signInOAuth("google.com"),
    signInMicrosoft: () => signInOAuth("microsoft.com"),
    async completeAuthReturn(requestUri) {
      return authenticate(async (epoch) => {
        await credentialTail;
        if (epoch !== sessionEpoch) return { signedIn: false };
        const attempt = parsePendingSignIn(await sessionIds.read());
        if (epoch !== sessionEpoch) return { signedIn: false };
        if (!attempt) {
          await queueCredentialOperation(epoch, () => sessionIds.clear());
          throw new AccountServiceError("sign_in_expired", "Sign-in expired. Start sign-in again");
        }
        const abort = new AbortController();
        oauthAbort = abort;
        let cancelTimer = () => {};
        try {
          cancelTimer = clock.schedule(() => abort.abort(), assertValid(attempt));
          return await finishOAuth(requestUri, attempt, epoch);
        } catch (error) {
          if (epoch !== sessionEpoch) return { signedIn: false };
          if (error instanceof AccountServiceError && error.code === "sign_in_expired")
            await clearPending(attempt, epoch);
          throw mapOAuthError(error, attempt.providerId);
        } finally {
          cancelTimer();
          if (oauthAbort === abort) oauthAbort = null;
        }
      });
    },
    async signOut() {
      const epoch = advanceSessionEpoch();
      oauthAbort?.abort();
      oauthAbort = null;
      authenticating = false;
      setSession(null);
      await storeCredential(null, epoch);
      await queueCredentialOperation(epoch, () => sessionIds.clear());
      return { signedIn: false };
    },
    updateAuthorizationLease,
    async updateAuthorization() {
      const lease = await updateAuthorizationLease();
      return lease ? { uid: lease.uid, idToken: lease.idToken } : null;
    },
  };
}

function memoryCredentialStore(): AccountCredentialStore {
  let value: string | null = null;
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

function parsePendingSignIn(raw: string | null): PendingSignIn | null {
  if (!raw) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (
    !isPendingRecord(value) ||
    value.version !== 1 ||
    (value.providerId !== "google.com" && value.providerId !== "microsoft.com") ||
    typeof value.sessionId !== "string" ||
    !value.sessionId.trim() ||
    value.continueUri !== googleAuthContinueUrl() ||
    typeof value.state !== "string" ||
    !value.state.trim() ||
    typeof value.createdAt !== "number" ||
    !Number.isFinite(value.createdAt) ||
    typeof value.expiresAt !== "number" ||
    !Number.isFinite(value.expiresAt) ||
    value.expiresAt !== value.createdAt + SIGN_IN_LIFETIME_MS
  )
    return null;
  return {
    version: 1,
    providerId: value.providerId,
    sessionId: value.sessionId,
    continueUri: value.continueUri,
    state: value.state,
    createdAt: value.createdAt,
    expiresAt: value.expiresAt,
  };
}

function isPendingRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function providerError(
  providerId: OAuthProviderId,
  kind: "unavailable" | "timeout" | "cancelled",
): AccountServiceError {
  return new AccountServiceError(
    `${providerId === "microsoft.com" ? "microsoft" : "google"}_${kind}`,
    "Account provider sign-in could not complete",
  );
}

function mapOAuthError(error: unknown, providerId: OAuthProviderId): AccountServiceError {
  if (error instanceof AccountServiceError) {
    if (
      error.code === "sign_in_expired" ||
      error.code === "account_exists_with_different_credential"
    )
      return error;
    if (error.code === "google_timeout" || error.code === "microsoft_timeout")
      return providerError(providerId, "timeout");
    if (error.code === "google_cancelled" || error.code === "microsoft_cancelled")
      return providerError(providerId, "cancelled");
  }
  return providerError(providerId, "unavailable");
}
