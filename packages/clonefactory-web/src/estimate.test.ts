import { describe, expect, it } from "vitest";

import { buildEstimate } from "./estimate.js";

describe("buildEstimate", () => {
  it("leaves unknowns out of the totals", () => {
    const estimate = buildEstimate({
      pages: [
        {
          name: "out-0",
          url: "https://example.com/",
          title: "Home",
          headings: ["Welcome"],
          buttons: ["Start"],
          loggedIn: false,
          screenshot: null,
        },
      ],
      thumbs: [{ name: "out-0", title: "Home", url: "https://example.com/", thumbnail: null }],
      factoryMs: 12000,
      unknowns: [{ name: "Data", reason: "unseen" }],
    });
    expect(estimate.label).toBe("Estimate");
    expect(estimate.breakdown.length).toBeGreaterThan(0);
    expect(estimate.unknowns).toHaveLength(1);
    expect(estimate.personWeeksLow).toBeGreaterThan(0);
  });
});
