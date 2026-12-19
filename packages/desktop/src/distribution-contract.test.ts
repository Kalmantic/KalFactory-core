import { describe, expect, it } from "vitest";
import { resolveDesktopDisplayNames, resolveDesktopDistribution } from "./distribution-contract";

describe("desktop distribution contract", () => {
  it("uses the baked marker for packaged apps and ignores the launch environment", () => {
    expect(
      resolveDesktopDistribution({
        isPackaged: true,
        packagedMarker: "self-hosted",
        environment: { OPENKALS_DISTRIBUTION: "official" },
      }),
    ).toMatchObject({
      id: "self-hosted",
      productName: "KalFactory R Edition",
      officialUpdater: false,
    });
  });

  it("falls back to self-hosted for an older package with no marker", () => {
    expect(resolveDesktopDistribution({ isPackaged: true })).toMatchObject({
      id: "self-hosted",
      officialAccount: false,
      officialOAuthProtocol: false,
    });
  });

  it("uses the selector in development and rejects invalid values", () => {
    expect(
      resolveDesktopDistribution({
        isPackaged: false,
        environment: { OPENKALS_DISTRIBUTION: "official" },
      }).productName,
    ).toBe("KalFactory R Edition");
    expect(() =>
      resolveDesktopDistribution({
        isPackaged: false,
        environment: { OPENKALS_DISTRIBUTION: "enterprise" },
      }),
    ).toThrow(/must be exactly/);
    expect(() =>
      resolveDesktopDistribution({ isPackaged: true, packagedMarker: "enterprise" }),
    ).toThrow("Invalid packaged distribution marker");
  });

  it("never lets a launch environment override packaged visible identity", () => {
    const distribution = resolveDesktopDistribution({
      isPackaged: true,
      packagedMarker: "self-hosted",
      environment: { OPENKALS_DISTRIBUTION: "official" },
    });

    expect(
      resolveDesktopDisplayNames({
        distribution,
        isPackaged: true,
        testAppName: "KalFactory",
      }),
    ).toEqual({ appName: "KalFactory R Edition", windowTitle: "KalFactory R Edition" });
    expect(
      resolveDesktopDisplayNames({
        distribution,
        isPackaged: false,
        testAppName: "Test Desktop",
      }),
    ).toEqual({ appName: "Test Desktop", windowTitle: "Test Desktop" });
  });
});
