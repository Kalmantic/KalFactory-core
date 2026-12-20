import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { APP_COPY, CTA_LABEL, OFFER_LINE } from "./copy.js";

describe("plan copy", () => {
  it("keeps the offer waiting on Rajan and treats the CTA as approved", () => {
    const source = readFileSync(new URL("./copy.ts", import.meta.url), "utf8");
    expect(source).toContain("TODO-copy-approval-Rajan");
    expect(source).not.toContain("TODO-copy-from-Rajan");
    expect(APP_COPY.plan.offer).toBe(OFFER_LINE);
    expect(APP_COPY.plan.cta).toBe(CTA_LABEL);
    expect(CTA_LABEL).toBe("Want us to build this for real?");
    expect(OFFER_LINE).toContain("Six months of competitor-gap software");
  });

  it("keeps the plan short and the setup to five bullets", () => {
    expect(APP_COPY.plan.numbers).toContain("{personWeeks}");
    expect(APP_COPY.plan.setupItems).toHaveLength(5);
    expect(APP_COPY.plan.timeline).toHaveLength(3);
    expect(APP_COPY.plan.unknownOwner).toBe("To scope with you");
  });
});
