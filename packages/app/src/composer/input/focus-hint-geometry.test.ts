import { describe, expect, it } from "vitest";
import { focusHintFits } from "./focus-hint-geometry";

describe("focusHintFits", () => {
  const base = {
    textStart: 16,
    placeholderWidth: 180,
    hintLeft: 220,
    hintRight: 300,
    inputRight: 320,
  };

  it("keeps a readable hint with at least eight pixels between placeholder and hint", () => {
    expect(focusHintFits(base)).toBe(true);
    expect(focusHintFits({ ...base, hintLeft: 204 })).toBe(true);
  });

  it("hides the hint when high text, localized copy, or a narrow pane overlaps it", () => {
    expect(focusHintFits({ ...base, placeholderWidth: 220 })).toBe(false);
    expect(focusHintFits({ ...base, hintLeft: 203 })).toBe(false);
    expect(focusHintFits({ ...base, inputRight: 299 })).toBe(false);
  });

  it("fails closed when the layout cannot be measured", () => {
    expect(focusHintFits({ ...base, placeholderWidth: 0 })).toBe(false);
    expect(focusHintFits({ ...base, hintLeft: Number.NaN })).toBe(false);
  });
});
