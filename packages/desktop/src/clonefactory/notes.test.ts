import { describe, expect, it } from "vitest";

import { TEMPLATE_MARK, templatedNote } from "./notes.js";

const page = {
  name: "out-0",
  url: "https://mtrajan.com/naval-for-kids",
  title: "Naval for Kids",
  headings: ["Naval for Kids"],
  buttons: [],
  loggedIn: false,
  screenshot: null,
};

describe("templatedNote", () => {
  it("labels the note and names the picked pages", () => {
    const text = templatedNote("researcher", [page], "their onboarding flow");
    expect(text.startsWith(TEMPLATE_MARK)).toBe(true);
    expect(text).toContain("Naval for Kids");
    expect(text).toContain("https://mtrajan.com/naval-for-kids");
  });
});
