import type { AccountSnapshot } from "@/desktop/account/types";

export type DesktopAccountGatePhase = "app" | "loading" | "gate";

function isElectronUserAgent(userAgent: string): boolean {
  return /Electron/i.test(userAgent);
}

export function readDesktopAccountRequiredFlag(): boolean | undefined {
  if (typeof window === "undefined") {
    return undefined;
  }
  const flag = window.openkalsDesktop?.accountRequired;
  return typeof flag === "boolean" ? flag : undefined;
}

export function requiresDesktopAccount(input: {
  hasElectronBridge: boolean;
  userAgent: string;
  accountRequired?: boolean;
}): boolean {
  if (input.accountRequired === false) {
    return false;
  }
  return input.hasElectronBridge || isElectronUserAgent(input.userAgent);
}

export function resolveDesktopAccountGate(input: {
  isElectron: boolean;
  snapshot: AccountSnapshot | null;
}): DesktopAccountGatePhase {
  if (!input.isElectron) {
    return "app";
  }
  if (input.snapshot === null) {
    return "loading";
  }
  if (input.snapshot.signedIn) {
    return "app";
  }
  return "gate";
}
