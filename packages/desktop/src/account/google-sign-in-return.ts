import { AccountServiceError } from "./account-session.js";
import { oauthStateFromUrl, parseOpenFactoryGoogleAuthReturn } from "./google-sign-in-callback.js";

export type GoogleAuthDeliverResult = "waited" | "queued" | "ignored";

let pending: URL | null = null;
let waiter: { state: string; deliver(url: URL): void; abort(): void } | null = null;

export function deliverGoogleAuthReturn(urlString: string): GoogleAuthDeliverResult | null {
  const url = parseOpenFactoryGoogleAuthReturn(urlString);
  if (!url) return null;
  const state = oauthStateFromUrl(url);
  if (!state) return "ignored";
  if (waiter) {
    if (state !== waiter.state) return "ignored";
    const current = waiter;
    pending = null;
    current.deliver(url);
    return "waited";
  }
  pending = url;
  return "queued";
}

export function takeQueuedGoogleAuthReturn(): URL | null {
  const url = pending;
  pending = null;
  return url;
}

export function waitForGoogleAuthReturn(signal: AbortSignal, expectedState: string): Promise<URL> {
  if (signal.aborted) {
    return Promise.reject(new AccountServiceError("google_timeout", "Google sign-in timed out"));
  }
  if (!expectedState?.trim() || waiter)
    return Promise.reject(
      new AccountServiceError("google_unavailable", "Account callback is unavailable"),
    );
  if (pending) {
    const url = pending;
    pending = null;
    if (oauthStateFromUrl(url) === expectedState) return Promise.resolve(url);
  }
  return new Promise((resolve, reject) => {
    const current = {
      state: expectedState,
      deliver(url: URL) {
        cleanup();
        resolve(url);
      },
      abort() {
        cleanup();
        reject(new AccountServiceError("google_timeout", "Google sign-in timed out"));
      },
    };
    function cleanup() {
      signal.removeEventListener("abort", onAbort);
      if (waiter === current) waiter = null;
    }
    const onAbort = () => {
      if (waiter === current) current.abort();
    };
    waiter = current;
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function resetGoogleAuthReturnForTests(): void {
  pending = null;
  waiter?.abort();
  waiter = null;
}
