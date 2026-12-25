import { describe, expect, it } from "vitest";

import { validateIntake } from "./validate.js";

const base = {
  url: "https://mtrajan.com/naval-for-kids",
  note: "",
  companySite: "mtrajan.com",
  email: "demo@mtrajan.com",
};

describe("validateIntake", () => {
  it("accepts a work email on the company domain", () => {
    const result = validateIntake(base);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.domain).toBe("mtrajan.com");
  });

  it("rejects a free mailbox", () => {
    const result = validateIntake({ ...base, email: "demo@gmail.com" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/work email/i);
  });

  it("explains a domain mismatch", () => {
    const result = validateIntake({ ...base, email: "demo@other.com" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/other\.com/);
  });
});
