import { describe, expect, it } from "vitest";

import { inRequestedPath } from "./crawl.js";

describe("inRequestedPath", () => {
  it("keeps the requested path and its children", () => {
    const start = "https://mtrajan.com/naval-for-kids";
    expect(inRequestedPath(start, start)).toBe(true);
    expect(inRequestedPath("https://mtrajan.com/naval-for-kids/lesson-1", start)).toBe(true);
    expect(inRequestedPath("https://mtrajan.com/", start)).toBe(false);
    expect(
      inRequestedPath(
        "https://mtrajan.com/linkedin/we-rewrote-our-software-factory-three-times/",
        start,
      ),
    ).toBe(false);
  });

  it("lets a home-page request follow the rest of the site", () => {
    expect(inRequestedPath("https://mtrajan.com/about", "https://mtrajan.com/")).toBe(true);
  });
});
