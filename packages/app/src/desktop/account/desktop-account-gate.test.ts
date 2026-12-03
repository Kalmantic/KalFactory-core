import { describe, expect, it } from "vitest";
import { requiresDesktopAccount, resolveDesktopAccountGate } from "./desktop-account-gate";

describe("requiresDesktopAccount", () => {
  it("does not require an account in a normal browser", () => {
    expect(
      requiresDesktopAccount({
        hasElectronBridge: false,
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/120.0.0.0",
      }),
    ).toBe(false);
  });

  it("requires an account when the Electron bridge is present", () => {
    expect(
      requiresDesktopAccount({
        hasElectronBridge: true,
        userAgent: "Mozilla/5.0 Chrome/120.0.0.0",
      }),
    ).toBe(true);
  });

  it("requires an account from the Electron user agent even before the bridge loads", () => {
    expect(
      requiresDesktopAccount({
        hasElectronBridge: false,
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Electron/41.2.0 Safari/537.36",
      }),
    ).toBe(true);
  });

  it("skips the gate when the desktop host says the account is not required", () => {
    expect(
      requiresDesktopAccount({
        hasElectronBridge: true,
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Electron/41.2.0 Safari/537.36",
        accountRequired: false,
      }),
    ).toBe(false);
  });
});

describe("resolveDesktopAccountGate", () => {
  it("lets mobile and browser web through without an account", () => {
    expect(resolveDesktopAccountGate({ isElectron: false, snapshot: null })).toBe("app");
    expect(resolveDesktopAccountGate({ isElectron: false, snapshot: { signedIn: false } })).toBe(
      "app",
    );
  });

  it("waits for the Electron snapshot before showing the app", () => {
    expect(resolveDesktopAccountGate({ isElectron: true, snapshot: null })).toBe("loading");
  });

  it("blocks Electron until the packaged account is signed in", () => {
    expect(resolveDesktopAccountGate({ isElectron: true, snapshot: { signedIn: false } })).toBe(
      "gate",
    );
  });

  it("opens the app after Electron sign-in", () => {
    expect(
      resolveDesktopAccountGate({
        isElectron: true,
        snapshot: { signedIn: true, displayName: "Ada", email: "ada@example.com" },
      }),
    ).toBe("app");
  });
});
