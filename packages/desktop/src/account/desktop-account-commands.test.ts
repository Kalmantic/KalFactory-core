import { describe, expect, it, vi } from "vitest";
import { createDesktopAccountCommandHandlers } from "./desktop-account-commands.js";
import type { AccountSnapshot } from "./account-session.js";
import { AccountServiceError } from "./account-session.js";
import type { FirebaseAccountService } from "./firebase-account-service.js";
import { encodeConnectionOfferToUrl } from "@openkals/protocol/connection-offer";

function fakeAccounts(
  overrides: Partial<FirebaseAccountService> & Pick<FirebaseAccountService, "snapshot">,
): FirebaseAccountService {
  const signedOut = async (): Promise<AccountSnapshot> => ({ signedIn: false });
  return {
    snapshot: overrides.snapshot,
    signInEmail: overrides.signInEmail ?? signedOut,
    signUpEmail: overrides.signUpEmail ?? signedOut,
    signInGoogle: overrides.signInGoogle ?? signedOut,
    signInMicrosoft: overrides.signInMicrosoft ?? signedOut,
    completeAuthReturn: overrides.completeAuthReturn ?? signedOut,
    signOut: overrides.signOut ?? signedOut,
    uid: overrides.uid ?? (() => null),
    updateAuthorization: overrides.updateAuthorization ?? (async () => null),
    updateAuthorizationLease: overrides.updateAuthorizationLease ?? (async () => null),
  };
}

const analytics = {
  capture: vi.fn(),
  identity: vi.fn(),
  aliasAccount: vi.fn(),
  rotateAnonymousIdentity: vi.fn(),
};

describe("desktop account commands", () => {
  it("aliases Microsoft sign-in using the same safe account snapshot", async () => {
    const aliases: string[] = [];
    const signedIn: AccountSnapshot = {
      signedIn: true,
      email: "Person@Example.com",
      displayName: "Person",
    };
    const handlers = createDesktopAccountCommandHandlers({
      accounts: fakeAccounts({
        snapshot: async () => ({ signedIn: false }),
        signInMicrosoft: async () => signedIn,
      }),
      analytics: {
        ...analytics,
        aliasAccount: async (email) => {
          aliases.push(email);
        },
      },
      hostClaims: { publish: async () => undefined },
    });
    expect(await handlers.sign_in_account_microsoft()).toEqual({ ok: true, snapshot: signedIn });
    expect(aliases).toEqual(["person@example.com"]);
  });
  it("aliases the anonymous installation onto the signed-in email, not the Firebase uid", async () => {
    const signedIn: AccountSnapshot = {
      signedIn: true,
      displayName: "Kashi",
      email: "Kashi@Kalmantic.com",
    };
    const handlers = createDesktopAccountCommandHandlers({
      analytics,
      hostClaims: { publish: async () => undefined },
      accounts: fakeAccounts({
        snapshot: async () => signedIn,
        signInGoogle: async () => signedIn,
        uid: () => "uid_1",
      }),
    });

    expect(handlers.sign_in_account_email).toBeUndefined();
    expect(handlers.sign_up_account_email).toBeUndefined();
    const result = await handlers.sign_in_account_google();
    expect(result).toEqual({ ok: true, snapshot: signedIn });
    expect(JSON.stringify(result)).not.toContain("uid_1");
    expect(analytics.aliasAccount).toHaveBeenCalledWith("kashi@kalmantic.com");
  });

  it("aliases Google sign-in onto the account email", async () => {
    const localAnalytics = {
      capture: vi.fn(),
      identity: vi.fn(),
      aliasAccount: vi.fn(),
      rotateAnonymousIdentity: vi.fn(),
    };
    const signedIn: AccountSnapshot = {
      signedIn: true,
      displayName: "Kashi",
      email: "kashi@kalmantic.com",
    };
    const handlers = createDesktopAccountCommandHandlers({
      analytics: localAnalytics,
      hostClaims: { publish: async () => undefined },
      accounts: fakeAccounts({
        snapshot: async () => signedIn,
        signInGoogle: async () => signedIn,
        uid: () => "uid_1",
      }),
    });

    expect(await handlers.sign_in_account_google()).toEqual({ ok: true, snapshot: signedIn });
    expect(localAnalytics.aliasAccount).toHaveBeenCalledWith("kashi@kalmantic.com");
  });

  it("rotates the anonymous analytics epoch on sign-out without calling provider logout", async () => {
    const localAnalytics = {
      capture: vi.fn(),
      identity: vi.fn(),
      aliasAccount: vi.fn(),
      rotateAnonymousIdentity: vi.fn(),
    };
    const signOut = vi.fn(async (): Promise<AccountSnapshot> => ({ signedIn: false }));
    const handlers = createDesktopAccountCommandHandlers({
      analytics: localAnalytics,
      hostClaims: { publish: async () => undefined },
      accounts: fakeAccounts({
        snapshot: async () => ({ signedIn: false }),
        signOut,
      }),
    });

    expect(await handlers.sign_out_account()).toEqual({
      ok: true,
      snapshot: { signedIn: false },
    });
    expect(localAnalytics.rotateAnonymousIdentity).toHaveBeenCalledTimes(1);
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it("returns typed Google unavailability without tokens", async () => {
    const handlers = createDesktopAccountCommandHandlers({
      analytics: {
        capture: vi.fn(),
        identity: vi.fn(),
        aliasAccount: vi.fn(),
        rotateAnonymousIdentity: vi.fn(),
      },
      hostClaims: { publish: async () => undefined },
      accounts: fakeAccounts({
        snapshot: async () => ({ signedIn: false }),
        signInGoogle: async () => {
          throw new AccountServiceError("google_unavailable", "Google sign-in is unavailable");
        },
      }),
    });

    expect(await handlers.sign_in_account_google()).toEqual({
      ok: false,
      code: "google_unavailable",
      message: "Google sign-in is unavailable",
    });
  });

  it("hands the renderer an ID token to present, never the refresh token", async () => {
    const handlers = createDesktopAccountCommandHandlers({
      analytics,
      hostClaims: { publish: async () => undefined },
      accounts: fakeAccounts({
        snapshot: async () => ({ signedIn: false }),
        updateAuthorizationLease: async () => ({
          uid: "uid_1",
          idToken: "id-token",
          generation: 1,
          signal: new AbortController().signal,
          isCurrent: () => true,
        }),
      }),
    });
    expect(await handlers.get_account_identity_token()).toEqual({ ok: true, idToken: "id-token" });

    const signedOut = createDesktopAccountCommandHandlers({
      analytics,
      hostClaims: { publish: async () => undefined },
      accounts: fakeAccounts({ snapshot: async () => ({ signedIn: false }) }),
    });
    expect(await signedOut.get_account_identity_token()).toEqual({ ok: true, idToken: null });
  });

  it("publishes a host claim for the signed-in account", async () => {
    const published: string[] = [];
    const handlers = createDesktopAccountCommandHandlers({
      analytics,
      hostClaims: {
        publish: async ({ uid, claim }) => {
          published.push(`${uid}:${claim.serverId}`);
        },
      },
      accounts: fakeAccounts({
        snapshot: async () => ({
          signedIn: true,
          email: "kashi@kalmantic.com",
          displayName: "Kashi",
        }),
        updateAuthorizationLease: async () => ({
          uid: "uid_1",
          idToken: "id",
          generation: 1,
          signal: new AbortController().signal,
          isCurrent: () => true,
        }),
      }),
    });
    const url = encodeConnectionOfferToUrl(
      {
        v: 2,
        serverId: "server-123",
        daemonPublicKeyB64: "pubkey",
        relay: { endpoint: "relay.openfactoryai.co:443", useTls: true },
      },
      "https://openfactoryai-pair.web.app",
    );
    expect(await handlers.publish_account_host_claim({ url, hostname: "kashi-mac" })).toEqual({
      ok: true,
      published: true,
    });
    expect(published).toEqual(["uid_1:server-123"]);
  });

  it("skips publish when the desktop account has no authorization lease", async () => {
    const published: string[] = [];
    const handlers = createDesktopAccountCommandHandlers({
      analytics,
      hostClaims: {
        publish: async ({ uid, claim }) => {
          published.push(`${uid}:${claim.serverId}`);
        },
      },
      accounts: fakeAccounts({
        snapshot: async () => ({ signedIn: false }),
        updateAuthorizationLease: async () => null,
      }),
    });
    const url = encodeConnectionOfferToUrl(
      {
        v: 2,
        serverId: "server-123",
        daemonPublicKeyB64: "pubkey",
        relay: { endpoint: "relay.openfactoryai.co:443", useTls: true },
      },
      "https://openfactoryai-pair.web.app",
    );
    expect(await handlers.publish_account_host_claim({ url, hostname: "kashi-mac" })).toEqual({
      ok: true,
      published: false,
    });
    expect(published).toEqual([]);
  });
});
