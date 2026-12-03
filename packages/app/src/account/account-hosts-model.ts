import {
  encodeHostClaimToOfferUrl,
  type AccountHostClaim,
} from "@openkals/protocol/account-host-claim";
import { DEFAULT_APP_BASE_URL } from "@openkals/protocol/daemon-endpoints";
import type { HostClaimStore } from "./host-claim-store";
import {
  googleReturnHasResult,
  type WebAccountService,
  type WebAccountSnapshot,
} from "./web-account";
import { WebAccountError } from "./identity-toolkit";

export type AccountHostsState =
  | { status: "signedOut" }
  | { status: "signingIn" }
  | {
      status: "signedIn";
      email: string | null;
      hosts: AccountHostClaim[];
      hostsStatus: "loading" | "ready" | "error";
      error: string | null;
    };

export interface AccountHostsModel {
  getState(): AccountHostsState;
  subscribe(listener: () => void): () => void;
  load(): Promise<void>;
  signIn(): Promise<void>;
  signOut(): Promise<void>;
  connectUrl(serverId: string): string | null;
}

export function openAccountHostsModel(input: {
  accounts: WebAccountService;
  claims: HostClaimStore;
  continueUri: string;
  href: string;
  appBaseUrl?: string;
}): AccountHostsModel {
  let state: AccountHostsState = { status: "signedOut" };
  const listeners = new Set<() => void>();
  const appBaseUrl = input.appBaseUrl ?? DEFAULT_APP_BASE_URL;

  function publish(next: AccountHostsState) {
    state = next;
    for (const listener of listeners) listener();
  }

  async function signedInFromSnapshot(snapshot: Extract<WebAccountSnapshot, { signedIn: true }>) {
    const auth = await input.accounts.authorization();
    if (!auth) {
      publish({ status: "signedOut" });
      return;
    }
    publish({
      status: "signedIn",
      email: snapshot.email,
      hosts: [],
      hostsStatus: "loading",
      error: null,
    });
    try {
      const hosts = await input.claims.list(auth);
      if (state.status !== "signedIn") return;
      publish({
        status: "signedIn",
        email: snapshot.email,
        hosts,
        hostsStatus: "ready",
        error: null,
      });
    } catch {
      if (state.status !== "signedIn") return;
      publish({
        status: "signedIn",
        email: snapshot.email,
        hosts: [],
        hostsStatus: "error",
        error: "loadFailed",
      });
    }
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async load() {
      if (googleReturnHasResult(input.href)) {
        const snapshot = await input.accounts.completeGoogleReturn(input.href);
        if (!snapshot.signedIn) {
          publish({ status: "signedOut" });
          return;
        }
        await signedInFromSnapshot(snapshot);
        return;
      }
      const snapshot = await input.accounts.snapshot();
      if (!snapshot.signedIn) {
        publish({ status: "signedOut" });
        return;
      }
      await signedInFromSnapshot(snapshot);
    },
    async signIn() {
      publish({ status: "signingIn" });
      try {
        await input.accounts.signInGoogle({ href: input.href, continueUri: input.continueUri });
      } catch (error) {
        publish({ status: "signedOut" });
        if (error instanceof WebAccountError) throw error;
        throw new WebAccountError("unavailable", "Account service is unavailable");
      }
    },
    async signOut() {
      await input.accounts.signOut();
      publish({ status: "signedOut" });
    },
    connectUrl(serverId) {
      if (state.status !== "signedIn") return null;
      const claim = state.hosts.find((host) => host.serverId === serverId);
      if (!claim) return null;
      return encodeHostClaimToOfferUrl(claim, appBaseUrl);
    },
  };
}
