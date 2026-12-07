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

it("updates both previous display names while preserving connection and CLI identifiers", () => {
  expect(
    applyDistributionProductName(
      "Software Factory is built in. Update open-Factory, then use openkals://agent/123 and the openkals CLI.",
      "KalFactory",
    ),
  ).toBe(
    "KalFactory is built in. Update KalFactory, then use openkals://agent/123 and the openkals CLI.",
  );
});
