import { AccountServiceError, type AccountSnapshot } from "./account-session.js";
import type { FirebaseAccountService } from "./firebase-account-service.js";
import {
  accountAnalyticsDistinctId,
  type InstallationAnalytics,
} from "../analytics/installation-analytics.js";
import type { DesktopCommandHandler } from "../settings/desktop-settings-commands.js";
import { publishPairingOfferToAccount, type HostClaimPublisher } from "./host-claim-publisher.js";

export type AccountCommandResult =
  | { ok: true; snapshot: AccountSnapshot }
  | {
      ok: false;
      code: AccountServiceError["code"];
      message: string;
    };

export type HostClaimCommandResult =
  | { ok: true; published: boolean }
  | {
      ok: false;
      code: AccountServiceError["code"];
      message: string;
    };

export function createDesktopAccountCommandHandlers(input: {
  accounts: FirebaseAccountService;
  analytics: InstallationAnalytics;
  hostClaims: HostClaimPublisher;
}): Record<string, DesktopCommandHandler> {
  return {
    get_account_snapshot: () => wrap(() => input.accounts.snapshot()),
    sign_in_account_google: () =>
      wrap(async () => {
        const snapshot = await input.accounts.signInGoogle();
        await aliasSignedInAccount(input.analytics, snapshot);
        return snapshot;
      }),
    sign_in_account_microsoft: () =>
      wrap(async () => {
        const snapshot = await input.accounts.signInMicrosoft();
        await aliasSignedInAccount(input.analytics, snapshot);
        return snapshot;
      }),
    sign_out_account: () =>
      wrap(async () => {
        await input.analytics.rotateAnonymousIdentity();
        return input.accounts.signOut();
      }),
    publish_account_host_claim: (args) => publishClaim(input, args),
    get_account_identity_token: () => identityToken(input.accounts),
  };
}

export type IdentityTokenCommandResult = { ok: true; idToken: string | null } | { ok: false };

/**
 * A short-lived Firebase ID token for the renderer to present to its daemon
 * (`daemon.identity.present`), so the desktop shows as the signed-in person
 * on Settings → People. The refresh token never leaves the main process.
 */
async function identityToken(
  accounts: FirebaseAccountService,
): Promise<IdentityTokenCommandResult> {
  try {
    const lease = await accounts.updateAuthorizationLease();
    return lease && lease.isCurrent()
      ? { ok: true, idToken: lease.idToken }
      : { ok: true, idToken: null };
  } catch {
    return { ok: false };
  }
}

export async function aliasSignedInAccount(
  analytics: InstallationAnalytics,
  snapshot: AccountSnapshot,
): Promise<void> {
  const email = snapshot.signedIn ? accountAnalyticsDistinctId(snapshot.email) : null;
  if (email) await analytics.aliasAccount(email);
}

async function wrap(run: () => Promise<AccountSnapshot>): Promise<AccountCommandResult> {
  try {
    return { ok: true, snapshot: await run() };
  } catch (error) {
    if (error instanceof AccountServiceError) {
      return { ok: false, code: error.code, message: error.message };
    }
    return { ok: false, code: "unavailable", message: "Account service is unavailable" };
  }
}

async function publishClaim(
  input: {
    accounts: FirebaseAccountService;
    hostClaims: HostClaimPublisher;
  },
  args: Record<string, unknown> | undefined,
): Promise<HostClaimCommandResult> {
  const url = typeof args?.url === "string" ? args.url : "";
  const hostname = typeof args?.hostname === "string" ? args.hostname : null;
  try {
    const lease = await input.accounts.updateAuthorizationLease();
    const result = await publishPairingOfferToAccount({
      publisher: input.hostClaims,
      authorization: lease ? { uid: lease.uid, idToken: lease.idToken } : null,
      url,
      hostname,
    });
    return { ok: true, published: result === "published" };
  } catch (error) {
    if (error instanceof AccountServiceError) {
      return { ok: false, code: error.code, message: error.message };
    }
    return {
      ok: false,
      code: "unavailable",
      message: "Couldn't publish this machine to your account",
    };
  }
}
