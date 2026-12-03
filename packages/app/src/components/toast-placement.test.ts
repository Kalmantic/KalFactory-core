import { describe, expect, it } from "vitest";
import { HEADER_INNER_HEIGHT } from "@/constants/layout";
import { toastHeaderBandOffset } from "./toast-placement";

describe("toastHeaderBandOffset", () => {
  it("keeps an app-shell toast in the header band so it does not cover Floor", () => {
    const insetTop = 12;
    const spacing = 8;
    const offset = toastHeaderBandOffset({
      placement: "app-shell",
      insetTop,
      spacing,
    });
    expect(offset).toBe(insetTop + spacing);
    expect(offset).toBeLessThan(insetTop + HEADER_INNER_HEIGHT);
  });

  it("keeps a panel toast at the panel spacing", () => {
    expect(toastHeaderBandOffset({ placement: "panel", insetTop: 20, spacing: 8 })).toBe(8);
  });
});
