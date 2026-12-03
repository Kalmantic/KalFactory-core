import { appDistribution } from "@/constants/distribution";
import { getIsElectron, isWeb } from "@/constants/platform";
import { invokeDesktopCommand } from "@/desktop/electron/invoke";
import { subscribeDesktopAccountSession } from "@/desktop/account/desktop-account-session";
import { resolveWebAccountService } from "./web-account-runtime";

/** Where this app gets a Firebase ID token to present to its hosts. */
export interface IdentityTokenSource {
  /** Null means signed out; transient failures throw and retain the current identity. */
  getIdToken(): Promise<string | null>;
  /** Fires when the signed-in account may have changed. */
  subscribeAccountChanges?: (listener: () => void) => () => void;
}

async function desktopIdToken(): Promise<string | null> {
  const result = await invokeDesktopCommand<unknown>("get_account_identity_token");
  if (typeof result !== "object" || result === null)
    throw new Error("Account identity response is invalid");
  const { ok, idToken } = result as { ok?: unknown; idToken?: unknown };
  if (ok !== true) throw new Error("Account identity is temporarily unavailable");
  if (idToken === null) return null;
  if (typeof idToken !== "string" || idToken.length === 0)
    throw new Error("Account identity response is invalid");
  return idToken;
}

/**
 * The desktop asks its main process, which holds the refresh token. A browser
 * uses its own web session. Native has no Firebase yet and presents nothing.
 */
export function resolveIdentityTokenSource(): IdentityTokenSource | null {
  if (!isWeb || !appDistribution.officialAccount) return null;
  if (getIsElectron()) {
    return { getIdToken: desktopIdToken, subscribeAccountChanges: subscribeDesktopAccountSession };
  }
  const accounts = resolveWebAccountService();
  if (!accounts) return null;
  return {
    async getIdToken() {
      return (await accounts.authorization())?.idToken ?? null;
    },
    subscribeAccountChanges: accounts.subscribeAccountChanges,
  };
}
