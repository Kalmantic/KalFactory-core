import { describe, expect, it } from "vitest";
import {
  desktopAccountAdditionalArguments,
  isDesktopAccountRequired,
  OPENFACTORY_SSO_DISABLED_SWITCH,
} from "./desktop-account-required.js";

describe("isDesktopAccountRequired", () => {
  it("is on for packaged Electron, or unpackaged when OPENFACTORY_SSO=1", () => {
    expect(isDesktopAccountRequired(true, {})).toBe(true);
    expect(isDesktopAccountRequired(false, {})).toBe(false);
    expect(isDesktopAccountRequired(false, { OPENFACTORY_SSO: "1" })).toBe(true);
    expect(isDesktopAccountRequired(true, { OPENFACTORY_SSO_DISABLED: "1" })).toBe(false);
    expect(
      isDesktopAccountRequired(false, {
        OPENFACTORY_SSO: "1",
        OPENFACTORY_SSO_DISABLED: "1",
      }),
    ).toBe(false);
  });

  it("passes a renderer switch only when SSO is off", () => {
    expect(desktopAccountAdditionalArguments(true)).toEqual([]);
    expect(desktopAccountAdditionalArguments(false)).toEqual([OPENFACTORY_SSO_DISABLED_SWITCH]);
  });

  it("never requires the official account in a self-hosted distribution", () => {
    expect(isDesktopAccountRequired(true, { OPENFACTORY_SSO: "1" }, false)).toBe(false);
  });
});
