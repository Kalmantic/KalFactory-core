import { AccountServiceError } from "./account-session.js";
import { oauthStateFromUrl, requireHttpsGoogleAuthUri } from "./google-sign-in-callback.js";

export interface BrowserSignInCapturePorts {
  openExternal(url: string): Promise<void>;
  waitForReturn(signal: AbortSignal, expectedState: string): Promise<URL>;
  claimProtocol(): void;
}

/** Owns logical capture; an admitted OS browser-open cannot be physically cancelled. */
export function createBrowserSignInCapture(ports: BrowserSignInCapturePorts) {
  return async (authUri: string, signal?: AbortSignal): Promise<URL> => {
    if (signal?.aborted) {
      throw new AccountServiceError("google_timeout", "Google sign-in timed out");
    }
    const startUrl = requireHttpsGoogleAuthUri(authUri);
    const expectedState = oauthStateFromUrl(new URL(startUrl));
    if (!expectedState) {
      throw new AccountServiceError("google_unavailable", "Account sign-in is unavailable");
    }
    const controller = new AbortController();
    const abortFromParent = () => controller.abort();
    signal?.addEventListener("abort", abortFromParent, { once: true });
    try {
      const done = ports.waitForReturn(controller.signal, expectedState);
      // Parent abort can reject the inbox while browser-open itself is still pending.
      void done.catch(() => undefined);
      try {
        ports.claimProtocol();
        const opening = ports.openExternal(startUrl);
        // Observe this one original promise immediately, even after capture ends.
        // Open fulfillment still waits for the inbox; late rejection cannot reopen capture.
        return await Promise.race([done, opening.then(() => done)]);
      } catch (error) {
        controller.abort();
        await done.catch(() => undefined);
        if (error instanceof AccountServiceError) throw error;
        throw new AccountServiceError("google_unavailable", "Google sign-in is unavailable");
      }
    } finally {
      signal?.removeEventListener("abort", abortFromParent);
    }
  };
}
