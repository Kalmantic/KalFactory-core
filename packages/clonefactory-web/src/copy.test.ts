import { describe, expect, it } from "vitest";

import { APP_COPY, CTA_LABEL, OFFER_LINE } from "./copy.js";

describe("plan copy", () => {
  it("keeps the offer and CTA as the approved constants", () => {
    expect(APP_COPY.plan.offer).toBe(OFFER_LINE);
    expect(APP_COPY.plan.cta).toBe(CTA_LABEL);
    expect(OFFER_LINE).toContain("Six months of competitor-gap software");
  });

  it("keeps the plan short and the setup to five bullets", () => {
    expect(APP_COPY.plan.numbers).toContain("{personWeeks}");
    expect(APP_COPY.plan.setupItems).toHaveLength(5);
    expect(APP_COPY.plan.timeline).toHaveLength(3);
    expect(APP_COPY.plan.unknownOwner).toBe("To scope with you");
  });
});
