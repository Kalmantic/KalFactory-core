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
  it("does not use the raw document title", () => {
    expect(namePage(lesson, 0)).toBe("Lesson page");
    expect(
      namePage(
        { ...lesson, url: "https://www.mtrajan.com/", headings: ["Thiyagarajan M (Rajan)"] },
        1,
      ),
    ).toBe("About page");
    expect(
      namePage({ ...lesson, url: "https://www.mtrajan.com/for-kids", headings: ["For Kids"] }, 2),
    ).toBe("Lesson list");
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
      "Lesson page",
      "Navigation",
      "Page images",
      "Embedded slide deck",
    ]);
  });
});
