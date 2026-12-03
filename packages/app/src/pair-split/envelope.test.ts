import { describe, expect, it } from "vitest";
import {
  buildPairMessageText,
  canSendPairMessage,
  pairAsk,
  parsePairMessageText,
  type PairMessage,
} from "./envelope";

const review: PairMessage = {
  from: "Lin",
  kind: "part",
  intent: "review",
  ask: pairAsk("review", ""),
  body: "Fall back to the region with that id,\nthen to the page's only status region.",
  projectContext: true,
};

describe("pair message envelope", () => {
  it("reads back exactly what was sent, so the card survives a reload", () => {
    expect(parsePairMessageText(buildPairMessageText(review))).toEqual(review);
  });

  it("tells the receiving agent who wrote it, what is asked and to use the project", () => {
    const text = buildPairMessageText(review);
    expect(text).toContain("Review this: what is wrong or missing, and what would you change?");
    expect(text).toContain("Part of a message from Lin:");
    expect(text).toContain("You both work in the same project.");
    expect(buildPairMessageText({ ...review, projectContext: false })).not.toContain(
      "same project",
    );
  });

  it("carries your note in place of the stock question, and Instruct needs one", () => {
    expect(pairAsk("opinion", "  Is the fallback too wide?  ")).toBe("Is the fallback too wide?");
    expect(canSendPairMessage("instruct", "", "body")).toBe(false);
    expect(canSendPairMessage("instruct", "Add the test.", "body")).toBe(true);
    expect(canSendPairMessage("opinion", "", "   ")).toBe(false);
  });

  it("keeps a body that itself quotes tags or another pair message", () => {
    const nested: PairMessage = {
      ...review,
      kind: "session",
      body: `Ada: see <quoted>x</quoted>\n${buildPairMessageText(review)}`,
    };
    expect(parsePairMessageText(buildPairMessageText(nested))).toEqual(nested);
  });

  it("treats ordinary messages, and a name with quotes, safely", () => {
    expect(parsePairMessageText("What's your read on this?")).toBeNull();
    expect(parsePairMessageText(`before\n${buildPairMessageText(review)}`)).toBeNull();
    const odd = buildPairMessageText({ ...review, from: 'Li"n <b>' });
    expect(parsePairMessageText(odd)?.from).toBe("Li n  b");
  });
});
