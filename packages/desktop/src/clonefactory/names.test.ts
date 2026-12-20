import { describe, expect, it } from "vitest";

import { namePage, nameParts } from "./names.js";

const lesson = {
  name: "out-0",
  url: "https://www.mtrajan.com/naval-for-kids",
  title: "Naval for Kids — Thiyagarajan M (Rajan)",
  headings: ["Naval for Kids"],
  buttons: [],
  loggedIn: false,
  screenshot: null,
};

describe("namePage", () => {
  it("uses the page title, then the heading", () => {
    expect(namePage(lesson, 0)).toBe("Naval for Kids");
    expect(
      namePage(
        {
          ...lesson,
          url: "https://www.mtrajan.com/",
          title: "Thiyagarajan M (Rajan)",
          headings: ["Thiyagarajan M (Rajan)"],
        },
        1,
      ),
    ).toBe("Thiyagarajan M (Rajan)");
    expect(
      namePage(
        {
          ...lesson,
          url: "https://www.mtrajan.com/for-kids",
          headings: ["Lessons"],
          title: "",
        },
        2,
      ),
    ).toBe("Lessons");
  });
});

describe("nameParts", () => {
  it("adds capabilities the capture saw", () => {
    const parts = nameParts(
      [lesson],
      [
        {
          nav: true,
          email: false,
          images: 1,
          links: 4,
          iframes: ["https://docs.google.com/presentation/d/e/demo/pubembed"],
        },
      ],
    );
    expect(parts.map((part) => part.name)).toEqual([
      "Naval for Kids",
      "Navigation",
      "Page images",
      "Embedded slide deck",
    ]);
  });
});
