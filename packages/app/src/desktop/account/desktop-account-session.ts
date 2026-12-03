import { useSyncExternalStore } from "react";
import { getAccountSnapshot } from "@/desktop/account/desktop-account";
import {
  readDesktopAccountRequiredFlag,
  requiresDesktopAccount,
} from "@/desktop/account/desktop-account-gate";
import type { AccountSnapshot } from "@/desktop/account/types";
import { listenToDesktopEvent } from "@/desktop/electron/events";
import { getIsElectron } from "@/constants/platform";

function currentRequiresDesktopAccount(): boolean {
  const userAgent = typeof navigator === "undefined" ? "" : navigator.userAgent;
  return requiresDesktopAccount({
    hasElectronBridge: getIsElectron(),
    userAgent,
    accountRequired: readDesktopAccountRequiredFlag(),
  });
}

let snapshot: AccountSnapshot | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeDesktopAccountSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getDesktopAccountSnapshot(): AccountSnapshot | null {
  return snapshot;
}

export function setDesktopAccountSnapshot(next: AccountSnapshot): void {
  snapshot = next;
  emit();
}

export function applyDesktopAccountEvent(payload: unknown): void {
  if (!isAccountSnapshot(payload)) return;
  setDesktopAccountSnapshot(payload);
}

function isAccountSnapshot(value: unknown): value is AccountSnapshot {
  if (typeof value !== "object" || value === null || !("signedIn" in value)) {
    return false;
  }
  if (value.signedIn === false) return true;
  return value.signedIn === true;
}

export async function loadDesktopAccountSession(): Promise<void> {
  if (!currentRequiresDesktopAccount()) {
    return;
  }
  try {
    setDesktopAccountSnapshot(await getAccountSnapshot());
  } catch {
    setDesktopAccountSnapshot({ signedIn: false });
  }
}

export function subscribeDesktopAccountEvents(): () => void {
  if (!currentRequiresDesktopAccount()) {
    return () => {};
  }
  let disposed = false;
  let unlisten: (() => void) | undefined;
  void listenToDesktopEvent<unknown>("account", applyDesktopAccountEvent)
    .then((fn) => {
      if (disposed) {
        fn();
        return undefined;
      }
      unlisten = fn;
      return undefined;
    })
    .catch(() => {});
  return () => {
    disposed = true;
    unlisten?.();
  };
}

export function useDesktopAccountSnapshot(): AccountSnapshot | null {
  return useSyncExternalStore(
    subscribeDesktopAccountSession,
    getDesktopAccountSnapshot,
    getDesktopAccountSnapshot,
  );
}
