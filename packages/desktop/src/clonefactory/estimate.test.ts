import { describe, expect, it } from "vitest";

import { buildEstimate, formatFactory } from "./estimate.js";
import { namePage } from "./names.js";

describe("buildEstimate", () => {
  it("leaves unknowns out of the totals and names pages from their title", () => {
    const page = {
      name: "out-0",
      url: "https://example.com/naval-for-kids",
      title: "Naval for Kids — Example",
      headings: ["Naval for Kids"],
      buttons: ["Start"],
      loggedIn: false,
      screenshot: null,
    };
    expect(namePage(page, 0)).toBe("Naval for Kids");
    const estimate = buildEstimate({
      pages: [page],
      features: [{ nav: true, email: false, images: 1, links: 3, iframes: [] }],
      thumbs: [
        {
          name: "out-0",
          title: "Naval for Kids",
          url: page.url,
          thumbnail: null,
          cloneShot: null,
        },
      ],
      factoryMs: 120000,
      unknowns: [{ name: "Data", reason: "unseen" }],
    });
    expect(estimate.label).toBe("Estimate");
    expect(estimate.breakdown.some((item) => item.name === "Naval for Kids")).toBe(true);
    expect(estimate.breakdown.some((item) => item.name === "Navigation")).toBe(true);
    expect(estimate.breakdown.every((item) => !item.reasoning.includes("headings and"))).toBe(true);
    expect(estimate.unknowns).toHaveLength(1);
    expect(estimate.factoryLabel).toBe("2 minutes");
  });

  it("shows a short run honestly in minutes", () => {
    expect(formatFactory(46000)).toBe("under 1 minute");
  });
});
