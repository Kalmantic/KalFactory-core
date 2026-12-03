import { stashPairingOffer, type OfferStashStorage } from "./offer-stash";
import type { IdentityToolkit, WebAccountUser } from "./identity-toolkit";
import { WebAccountError } from "./identity-toolkit";
import { ID_TOKEN_REFRESH_MARGIN_MS, idTokenExpiresAtMs } from "./id-token-expiry";

const REFRESH_KEY = "openfactory.account.refresh";
const SESSION_KEY = "openfactory.account.googleSession";

export type WebAccountSnapshot =
  | { readonly signedIn: false }
  | {
      readonly signedIn: true;
      readonly uid: string;
      readonly displayName: string | null;
      readonly email: string | null;
    };

export interface WebAccountService {
  subscribeAccountChanges(listener: () => void): () => void;
  snapshot(): Promise<WebAccountSnapshot>;
  authorization(): Promise<{ uid: string; idToken: string } | null>;
  signInGoogle(input: { href: string; continueUri: string }): Promise<void>;
  completeGoogleReturn(href: string): Promise<WebAccountSnapshot>;
  signOut(): Promise<WebAccountSnapshot>;
}

export interface LocationAssigner {
  assign(url: string): void;
}

function snapshotFromUser(user: WebAccountUser | null): WebAccountSnapshot {
  if (!user) return { signedIn: false };
  return {
    signedIn: true,
    uid: user.uid,
    displayName: user.displayName,
    email: user.email,
  };
}

export function googleReturnHasResult(href: string): boolean {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return false;
  }
  return (
    url.searchParams.has("code") ||
    url.searchParams.has("error") ||
    url.searchParams.has("id_token")
  );
}

export function createWebAccountService(input: {
  toolkit: IdentityToolkit;
  tokens: OfferStashStorage;
  ephemeral: OfferStashStorage;
  assign: LocationAssigner;
  now?: () => number;
}): WebAccountService {
  const now = input.now ?? Date.now;
  let user: WebAccountUser | null = null;
  let generation = 0;
  const accountListeners = new Set<() => void>();
  let completing: Promise<WebAccountSnapshot> | null = null;

  async function persist(next: WebAccountUser | null): Promise<WebAccountSnapshot> {
    generation += 1;
    user = next;
    if (next) input.tokens.setItem(REFRESH_KEY, next.refreshToken);
    else input.tokens.removeItem(REFRESH_KEY);
    for (const listener of accountListeners) listener();
    return snapshotFromUser(next);
  }

  async function restore(): Promise<WebAccountUser | null> {
    if (user) return user;
    const refreshToken = input.tokens.getItem(REFRESH_KEY);
    if (!refreshToken) return null;
    const run = generation;
    const restored = await input.toolkit.restoreWithRefreshToken(refreshToken);
    if (run !== generation) return user;
    user = restored;
    if (!restored) input.tokens.removeItem(REFRESH_KEY);
    else input.tokens.setItem(REFRESH_KEY, restored.refreshToken);
    return restored;
  }

  async function completeGoogleReturnOnce(href: string): Promise<WebAccountSnapshot> {
    const url = new URL(href);
    const sessionId = input.ephemeral.getItem(SESSION_KEY);
    if (url.searchParams.has("error")) {
      input.ephemeral.removeItem(SESSION_KEY);
      throw new WebAccountError("google_cancelled", "Google sign-in was cancelled");
    }
    if (!sessionId) {
      return snapshotFromUser(await restore());
    }
    if (!url.searchParams.has("code") && !url.searchParams.has("id_token")) {
      input.ephemeral.removeItem(SESSION_KEY);
      throw new WebAccountError("google_unavailable", "Google sign-in did not return a token");
    }
    input.ephemeral.removeItem(SESSION_KEY);
    return persist(
      await input.toolkit.signInWithGoogleCallback({
        requestUri: href,
        sessionId,
      }),
    );
  }

  return {
    subscribeAccountChanges(listener) {
      accountListeners.add(listener);
      return () => {
        accountListeners.delete(listener);
      };
    },
    async snapshot() {
      return snapshotFromUser(await restore());
    },
    async authorization() {
      let restored = await restore();
      if (!restored) return null;
      // The cached ID token lasts an hour; a stale one fails at the daemon.
      const expiresAt = idTokenExpiresAtMs(restored.idToken);
      if (expiresAt === null || expiresAt - now() < ID_TOKEN_REFRESH_MARGIN_MS) {
        const stale = restored;
        const run = generation;
        user = null;
        try {
          restored = await restore();
        } catch (error) {
          if (run === generation) user = stale;
          throw error;
        }
        if (!restored) return null;
      }
      return { uid: restored.uid, idToken: restored.idToken };
    },
    async signInGoogle({ href, continueUri }) {
      stashPairingOffer(href, input.ephemeral);
      const start = await input.toolkit.createGoogleAuthUri(continueUri);
      input.ephemeral.setItem(SESSION_KEY, start.sessionId);
      input.assign.assign(start.authUri);
    },
    async completeGoogleReturn(href) {
      if (completing) return completing;
      completing = completeGoogleReturnOnce(href).finally(() => {
        completing = null;
      });
      return completing;
    },
    async signOut() {
      return persist(null);
    },
  };
}
