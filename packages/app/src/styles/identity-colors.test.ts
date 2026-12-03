import { describe, expect, it } from "vitest";
import {
  IDENTITY_COLOR_NAMES,
  deriveIdentityColorName,
  identityColor,
  identityForeground,
  identityTint,
} from "@/styles/identity-colors";

function contrastRatio(foreground: string, background: string): number {
  const luminance = (hex: string) => {
    const channels = [1, 3, 5].map(
      (index) => Number.parseInt(hex.slice(index, index + 2), 16) / 255,
    );
    const linear = channels.map((channel) =>
      channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
    );
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  };
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

describe("identity colors", () => {
  it("keeps ten colors so existing derived assignments stay put", () => {
    expect(IDENTITY_COLOR_NAMES).toEqual([
      "violet",
      "sky",
      "emerald",
      "orange",
      "pink",
      "indigo",
      "teal",
      "red",
      "amber",
      "blue",
    ]);
  });

  it("keeps legacy derivation stable while rendering every identity neutrally", () => {
    expect(deriveIdentityColorName("openkals")).toBe("red");
    expect(deriveIdentityColorName("my-project")).toBe("violet");
    expect(deriveIdentityColorName("a")).toBe("red");
    expect(new Set(IDENTITY_COLOR_NAMES.map(identityColor))).toEqual(new Set(["#59564f"]));
    expect(new Set(IDENTITY_COLOR_NAMES.map((name) => identityForeground(name, "light")))).toEqual(
      new Set(["#57544e"]),
    );
    expect(new Set(IDENTITY_COLOR_NAMES.map((name) => identityForeground(name, "dark")))).toEqual(
      new Set(["#b8b4aa"]),
    );
    expect(new Set(IDENTITY_COLOR_NAMES.map(identityTint))).toEqual(new Set(["#6b68631a"]));
  });

  it("keeps the neutral identity fill readable under white initials", () => {
    for (const color of IDENTITY_COLOR_NAMES) {
      expect(contrastRatio(identityColor(color), "#ffffff")).toBeGreaterThanOrEqual(4.5);
    }
  });
});
