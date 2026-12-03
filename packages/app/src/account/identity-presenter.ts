import type { ConnectionState } from "@openkals/client/internal/daemon-client";
import { ID_TOKEN_REFRESH_MARGIN_MS, idTokenExpiresAtMs } from "./id-token-expiry";
import type { IdentityTokenSource } from "./identity-token-source";

const MIN_REPRESENT_DELAY_MS = 30_000;

export interface IdentityPresenterClient {
  subscribeConnectionStatus(listener: (state: ConnectionState) => void): () => void;
  getLastServerInfoMessage(): {
    features?: { multiplayer?: boolean; agentMessageAuthors?: boolean } | null;
  } | null;
  presentIdentity(idToken: string): Promise<unknown>;
  clearIdentity(): Promise<unknown>;
}

export interface IdentityPresenterTimers {
  now(): number;
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

const realTimers: IdentityPresenterTimers = {
  now: () => Date.now(),
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * Presents this app's Firebase ID token to a host after every connect, again
 * before the token expires, and when the account changes. Only hosts that
 * advertise `features.multiplayer` are asked. A host without a Firebase
 * project answers `unsupported`; the presenter then stops until reconnect.
 */
export function mountIdentityPresenter(input: {
  client: IdentityPresenterClient;
  source: IdentityTokenSource;
  timers?: IdentityPresenterTimers;
}): () => void {
  const { client, source } = input;
  const timers = input.timers ?? realTimers;
  let timer: unknown = null;
  let generation = 0;
  let connected = false;
  let disposed = false;

  function clearTimer(): void {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
  }

  function schedulePresentation(run: number, delayMs: number): void {
    if (run !== generation || disposed) return;
    clearTimer();
    timer = timers.setTimeout(() => {
      timer = null;
      void present();
    }, delayMs);
  }

  async function present(): Promise<void> {
    const run = ++generation;
    clearTimer();
    if (!connected || client.getLastServerInfoMessage()?.features?.multiplayer !== true) return;
    let idToken: string | null;
    try {
      idToken = await source.getIdToken();
    } catch {
      schedulePresentation(run, MIN_REPRESENT_DELAY_MS);
      return;
    }
    if (run !== generation || disposed) return;
    if (!idToken) {
      if (client.getLastServerInfoMessage()?.features?.agentMessageAuthors === true) {
        try {
          await client.clearIdentity();
        } catch {
          schedulePresentation(run, MIN_REPRESENT_DELAY_MS);
        }
      }
      return;
    }
    try {
      await client.presentIdentity(idToken);
    } catch (error) {
      if ((error as { code?: unknown }).code === "unsupported") return;
      schedulePresentation(run, MIN_REPRESENT_DELAY_MS);
      return;
    }
    if (run !== generation || disposed) return;
    const expiresAt = idTokenExpiresAtMs(idToken);
    if (expiresAt === null) return;
    const delay = Math.max(
      MIN_REPRESENT_DELAY_MS,
      expiresAt - ID_TOKEN_REFRESH_MARGIN_MS - timers.now(),
    );
    schedulePresentation(run, delay);
  }

  const unsubscribeStatus = client.subscribeConnectionStatus((state) => {
    const nowConnected = state.status === "connected";
    if (nowConnected === connected) return;
    connected = nowConnected;
    if (connected) {
      void present();
    } else {
      generation += 1;
      clearTimer();
    }
  });
  const unsubscribeAccount = source.subscribeAccountChanges?.(() => {
    void present();
  });

  return () => {
    disposed = true;
    generation += 1;
    clearTimer();
    unsubscribeStatus();
    unsubscribeAccount?.();
  };
}
