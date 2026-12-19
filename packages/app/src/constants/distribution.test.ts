import { describe, expect, it } from "vitest";
import { resolveAppDistribution } from "./distribution-contract";

describe("app distribution marker", () => {
  it("falls back safely to self-hosted when an older package has no marker", () => {
    expect(resolveAppDistribution(undefined)).toEqual({
      id: "self-hosted",
      productName: "KalFactory R Edition",
      brandName: "KalFactory R Edition",
      officialAccount: false,
      officialUpdater: false,
    });
  });

  it("accepts exact official and self-hosted baked profiles", () => {
    expect(
      resolveAppDistribution({
        id: "official",
        productName: "KalFactory R Edition",
        officialAccount: false,
        officialUpdater: false,
      }),
    ).toMatchObject({
      id: "official",
      productName: "KalFactory R Edition",
      brandName: "KalFactory R Edition",
    });
    expect(
      resolveAppDistribution({
        id: "self-hosted",
        productName: "KalFactory R Edition",
        officialAccount: false,
        officialUpdater: false,
      }),
    ).toMatchObject({ id: "self-hosted", productName: "KalFactory R Edition" });
  });

  it("aborts on malformed or internally inconsistent package markers", () => {
    for (const marker of [
      "official",
      { id: "enterprise" },
      {
        id: "self-hosted",
        productName: "Invalid Product",
        officialAccount: false,
        officialUpdater: false,
      },
    ]) {
      expect(() => resolveAppDistribution(marker)).toThrow(/distribution marker/i);
    }
  });
});
