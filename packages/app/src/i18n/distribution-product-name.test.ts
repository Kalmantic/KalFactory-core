import { describe, expect, it } from "vitest";
import { applyDistributionProductName } from "./distribution-product-name-contract";

describe("distribution product-name rendering", () => {
  it("preserves official copy", () => {
    expect(applyDistributionProductName("Update open-Factory", "open-Factory")).toBe(
      "Update open-Factory",
    );
  });

  it("renders self-hosted copy without changing technical openkals identifiers", () => {
    expect(
      applyDistributionProductName(
        "Update open-Factory, then open openkals://agent/123 with the openkals CLI",
        "openKals",
      ),
    ).toBe("Update openKals, then open openkals://agent/123 with the openkals CLI");
  });
});
