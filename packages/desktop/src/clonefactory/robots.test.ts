import { describe, expect, it } from "vitest";

import { allowedByRobots, parseRobots } from "./robots.js";

describe("robots", () => {
  it("honors Disallow for User-agent *", () => {
    const rules = parseRobots("User-agent: *\nDisallow: /private\n");
    expect(allowedByRobots("https://example.com/private/page", rules)).toBe(false);
    expect(allowedByRobots("https://example.com/public", rules)).toBe(true);
  });

  it("treats a missing HTML robots page as allow", () => {
    const rules = parseRobots("<!doctype html><title>Not found</title>");
    expect(allowedByRobots("https://example.com/", rules)).toBe(true);
  });
});
