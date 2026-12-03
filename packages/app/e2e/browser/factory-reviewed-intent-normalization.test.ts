import { describe, expect, test } from "vitest";
import { normalizedReviewedText } from "./factory-reviewed-intent-normalization";

describe("reviewed intent normalization", () => {
  test("matches casing and Markdown emphasis or inline-code differences", () => {
    const reviewedBrief = normalizedReviewedText(
      "**A USER** can add a `LOCAL` *task* ~~today~~.\n\nThe task remains visible.",
    );
    const reviewedIntent = normalizedReviewedText(
      "A user can add a local task today. The task remains visible.",
    );

    expect(reviewedBrief).toBe(reviewedIntent);
    expect(reviewedBrief).toContain(reviewedIntent);
  });

  test("preserves substantive mismatches while matching equivalent text", () => {
    const reviewedBrief = normalizedReviewedText("A user can add a local task.");
    const matchingIntent = normalizedReviewedText("**A USER** can add a `local` task.");
    const differentIntent = normalizedReviewedText("A user can delete a local task.");

    expect(reviewedBrief).toContain(matchingIntent);
    expect(reviewedBrief).not.toContain(differentIntent);
  });
});
