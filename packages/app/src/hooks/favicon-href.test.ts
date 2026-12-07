import { describe, expect, it } from "vitest";
import { faviconHref } from "./favicon-href";

describe("faviconHref", () => {
  it("points idle dark and light tabs at the KalFactory SVG", () => {
    expect(faviconHref("none", "dark")).toBe("/favicon-dark.svg?v=kalfactory-factory-v2");
    expect(faviconHref("none", "light")).toBe("/favicon-light.svg?v=kalfactory-factory-v2");
  });

  it("keeps the KalFactory icon unchanged across agent states", () => {
    expect(faviconHref("running", "dark")).toBe("/favicon-dark.svg?v=kalfactory-factory-v2");
    expect(faviconHref("attention", "light")).toBe("/favicon-light.svg?v=kalfactory-factory-v2");
  });
});
