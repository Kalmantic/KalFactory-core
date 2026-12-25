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

it.each([
  "OpenFactory",
  "openFactory",
  "Open-Factory",
  "open-Factory",
  "OpenKals",
  "openKals",
  "OpenKal",
  "openKal",
  "Software Factory",
])("renders the old %s display name as KalFactory", (name) =>
  expect(applyDistributionProductName(`Update ${name}.`, "KalFactory")).toBe("Update KalFactory."),
);

it("renders the previous KalFactory name as KalFactory R Edition once", () => {
  expect(applyDistributionProductName("Welcome to KalFactory", "KalFactory R Edition")).toBe(
    "Welcome to KalFactory R Edition",
  );
  expect(applyDistributionProductName("KalFactory R Edition", "KalFactory R Edition")).toBe(
    "KalFactory R Edition",
  );
});

it("preserves publisher credits, Factory actions and technical identifiers", () => {
  const copy =
    "Open Factory AI; OpenFactoryAI; Open Factory; openfactory://auth; .openfactory/evidence; openfactory.pr-prepare.v1; openkals://agent/123; OPENKALS_HOME";
  expect(applyDistributionProductName(copy, "KalFactory")).toBe(copy);
});
