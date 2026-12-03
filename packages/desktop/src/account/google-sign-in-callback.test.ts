import { describe, expect, it } from "vitest";
import { AccountServiceError } from "./account-session.js";
import {
  googleAuthContinueUrl,
  googleSignInCallbackError,
  googleSignInCallbackHasCredential,
  parseOpenFactoryGoogleAuthReturn,
  parseOpenFactoryGoogleAuthReturnFromArgv,
  requireHttpsGoogleAuthUri,
  partitionDesktopAuthArguments,
  isDesktopAuthNamespace,
  oauthStateFromUrl,
} from "./google-sign-in-callback.js";

const continueUrl = "https://factory.openfactoryai.co/";

describe("google sign-in callback", () => {
  it.each([
    ["?state=opaque%2Bvalue", "opaque+value"],
    ["#id_token=legacy&state=fragment-state", "fragment-state"],
    ["?state=", null],
    ["?state=one&state=one", null],
    ["?state=one#state=two", null],
    ["?code=one", null],
  ])("requires one opaque state for %s", (suffix, expected) => {
    expect(oauthStateFromUrl(new URL(`${continueUrl}${suffix}`))).toBe(expected);
  });
  it("consumes unsupported auth namespaces without exposing them to argv fallbacks or logs", () => {
    const argv = [
      "desktop",
      "openfactory://auth/microsoft?code=secret",
      "openkals://auth/future?token=secret",
      "/safe/project",
    ];
    expect(partitionDesktopAuthArguments(argv)).toEqual({
      hasAuth: true,
      callback: null,
      safeArgv: ["desktop", "/safe/project"],
    });
    expect(isDesktopAuthNamespace("OPENFACTORY://AUTH/google?code=secret")).toBe(true);
    expect(isDesktopAuthNamespace("openfactory://auth/google?code=secret")).toBe(true);
    expect(isDesktopAuthNamespace("openfactory://h/server/agent/id")).toBe(false);
  });
  it("recognizes the legacy alias as transport without selecting a provider", () => {
    const callback = "openfactory://auth/google?code=one&providerId=microsoft.com";
    expect(partitionDesktopAuthArguments(["desktop", callback])).toEqual({
      hasAuth: true,
      callback,
      safeArgv: ["desktop"],
    });
  });
  it("uses the factory.openfactoryai.co origin, not a path on the apex or the Firebase handler", () => {
    expect(googleAuthContinueUrl()).toBe(continueUrl);
    expect(googleAuthContinueUrl()).not.toContain("127.0.0.1");
    expect(googleAuthContinueUrl()).not.toContain("localhost");
    expect(googleAuthContinueUrl()).not.toContain("firebaseapp.com");
    expect(googleAuthContinueUrl()).not.toContain("/__/auth/handler");
    expect(googleAuthContinueUrl()).not.toContain("openfactoryai.co/factory");
  });

  it("refuses a non-https Google auth URI", () => {
    expect(() => requireHttpsGoogleAuthUri("openfactory://auth/google")).toThrow(
      AccountServiceError,
    );
    expect(() => requireHttpsGoogleAuthUri("http://accounts.google.com/o/oauth2/auth")).toThrow(
      AccountServiceError,
    );
    expect(
      requireHttpsGoogleAuthUri("https://accounts.google.com/o/oauth2/v2/auth?client_id=x"),
    ).toBe("https://accounts.google.com/o/oauth2/v2/auth?client_id=x");
  });

  it("reconstructs the factory HTTPS URL from openfactory://auth/google", () => {
    const url = parseOpenFactoryGoogleAuthReturn(
      "openfactory://auth/google?state=s&code=google-code&scope=email",
    );
    expect(url?.href).toBe(`${continueUrl}?state=s&code=google-code&scope=email`);
    expect(url && googleSignInCallbackHasCredential(url)).toBe(true);
    expect(url && googleSignInCallbackError(url)).toBe(false);
  });

  it("captures Google cancelling on the openfactory return", () => {
    const url = parseOpenFactoryGoogleAuthReturn("openfactory://auth/google?error=access_denied");
    expect(url?.href).toBe(`${continueUrl}?error=access_denied`);
    expect(url && googleSignInCallbackHasCredential(url)).toBe(false);
    expect(url && googleSignInCallbackError(url)).toBe(true);
  });

  it("rejects openkals, renderer loads, loopback, and an empty return", () => {
    expect(parseOpenFactoryGoogleAuthReturn("openkals://auth/google?code=x")).toBeNull();
    expect(parseOpenFactoryGoogleAuthReturn("openfactory://app/?code=x")).toBeNull();
    expect(parseOpenFactoryGoogleAuthReturn("openfactory://app/auth/google?code=x")).toBeNull();
    expect(
      parseOpenFactoryGoogleAuthReturn("http://127.0.0.1:9/__/auth/handler?code=x"),
    ).toBeNull();
    expect(parseOpenFactoryGoogleAuthReturn("openfactory://auth/google")).toBeNull();
    expect(parseOpenFactoryGoogleAuthReturn(`${continueUrl}?code=x`)).toBeNull();
  });

  it("reads the Google return from argv without treating it as an agent link", () => {
    expect(
      parseOpenFactoryGoogleAuthReturnFromArgv([
        "/Applications/Software Factory.app/Contents/MacOS/open-Factory",
        "openfactory://auth/google?code=from-argv",
      ]),
    ).toBe("openfactory://auth/google?code=from-argv");
    expect(
      parseOpenFactoryGoogleAuthReturnFromArgv([
        "openkals://h/server/agent/agent-1",
        "openfactory://app/",
      ]),
    ).toBeNull();
  });
});
