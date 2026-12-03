import { describe, expect, it } from "vitest";
import { faviconHref } from "./favicon-href";

describe("faviconHref", () => {
  it("points idle dark and light tabs at the Factory SVG", () => {
    expect(faviconHref("none", "dark")).toBe("/favicon-dark.svg?v=factory");
    expect(faviconHref("none", "light")).toBe("/favicon-light.svg?v=factory");
  });

  it("keeps the Factory icon unchanged across agent states", () => {
    expect(faviconHref("running", "dark")).toBe("/favicon-dark.svg?v=factory");
    expect(faviconHref("attention", "light")).toBe("/favicon-light.svg?v=factory");
  });
});
