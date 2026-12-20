import { describe, expect, it } from "vitest";

import { CTA_LABEL, OFFER_LINE, PLAN_COPY } from "./copy.js";

describe("plan copy", () => {
  it("keeps the offer and CTA as the approved constants", () => {
    expect(PLAN_COPY.offer).toBe(OFFER_LINE);
    expect(PLAN_COPY.cta).toBe(CTA_LABEL);
    expect(OFFER_LINE).toContain("Six months of competitor-gap software");
  });

  it("fills plan numbers from the estimate placeholders only", () => {
    expect(PLAN_COPY.numbers).toContain("{pages}");
    expect(PLAN_COPY.numbers).toContain("{personWeeks}");
    expect(PLAN_COPY.numbers).toContain("{calendarWeeks}");
    expect(PLAN_COPY.numbers).toContain("{factory}");
    expect(PLAN_COPY.setupNumbers).toContain("{pages}");
    expect(PLAN_COPY.operateNumbers).toContain("{personWeeks}");
    expect(PLAN_COPY.stages).toHaveLength(9);
    expect(PLAN_COPY.roles).toHaveLength(9);
    expect(PLAN_COPY.unknownOwner).toBe("to scope with you");
    expect(PLAN_COPY.timeline).toHaveLength(3);
  });
});
