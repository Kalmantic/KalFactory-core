import { describe, expect, it } from "vitest";
import {
  DEFAULT_THEME_FAMILY,
  darkBlackTheme,
  darkTheme,
  FONT_SIZE,
  getNextThemePreference,
  lightTheme,
  quietFactory,
  REGISTERED_THEMES,
  resolveThemePreference,
  THEME_OPTIONS,
} from "./theme";

describe("Typography scale", () => {
  it("names 14px as the default interface tier", () => {
    expect(FONT_SIZE).toEqual({
      code: 12,
      sm: 12,
      base: 14,
      lg: 16,
      xl: 18,
      "2xl": 20,
      "3xl": 22,
      "4xl": 26,
    });
  });
});

describe("Theme catalog", () => {
  it("defines Quiet Factory — Lemon as the system-following default family", () => {
    expect(DEFAULT_THEME_FAMILY).toEqual({
      name: "Quiet Factory — Lemon",
      defaultPreference: "auto",
      systemThemes: {
        light: "light",
        dark: "dark",
      },
    });
    expect(
      THEME_OPTIONS.flatMap((option) =>
        "family" in option ? [{ name: option.name, family: option.family }] : [],
      ),
    ).toEqual([
      { name: "light", family: "Quiet Factory — Lemon" },
      { name: "dark", family: "Quiet Factory — Lemon" },
      { name: "auto", family: "Quiet Factory — Lemon" },
    ]);
    expect(REGISTERED_THEMES[DEFAULT_THEME_FAMILY.systemThemes.light]).toBe(lightTheme);
    expect(REGISTERED_THEMES[DEFAULT_THEME_FAMILY.systemThemes.dark]).toBe(darkTheme);
  });

  it("owns the picker and shortcut order", () => {
    expect(THEME_OPTIONS.map((option) => option.name)).toEqual([
      "light",
      "dark",
      "auto",
      "neutral",
      "midnight",
      "warm",
      "slate",
      "black",
    ]);
    expect(getNextThemePreference("dark")).toBe("auto");
    expect(getNextThemePreference("black")).toBe("light");
    expect(resolveThemePreference("zinc")).toBe("neutral");
    expect(resolveThemePreference("claude")).toBe("warm");
    expect(resolveThemePreference("ghostty")).toBe("slate");
    expect(resolveThemePreference("pureBlack")).toBe("black");
    expect(resolveThemePreference("black")).toBe("black");
    expect(resolveThemePreference("unknown")).toBeNull();
  });
});

describe("Quiet factory roles", () => {
  it("does not expose pre-semantic color aliases", () => {
    const legacyAliases = [
      "background",
      "popover",
      "popoverForeground",
      "primary",
      "primaryForeground",
      "secondary",
      "secondaryForeground",
      "muted",
      "mutedForeground",
      "accentBorder",
      "input",
      "ring",
    ];

    for (const option of THEME_OPTIONS) {
      if (!("theme" in option)) continue;
      expect({
        theme: option.name,
        aliases: legacyAliases.filter((alias) => Object.hasOwn(option.theme.colors, alias)),
      }).toEqual({ theme: option.name, aliases: [] });
    }
  });

  it("keeps Lemon and Tangerine identical in light and dark", () => {
    expect(lightTheme.colors.accent).toBe(quietFactory.lemon);
    expect(darkTheme.colors.accent).toBe(quietFactory.lemon);
    expect(lightTheme.colors.accentForeground).toBe(quietFactory.ink);
    expect(darkTheme.colors.accentForeground).toBe(quietFactory.ink);
    expect(lightTheme.colors.destructive).toBe(quietFactory.tangerine);
    expect(darkTheme.colors.destructive).toBe(quietFactory.tangerine);
    expect(lightTheme.colors.destructiveForeground).toBe(quietFactory.ink);
    expect(lightTheme.colors.sendbackText).toBe(quietFactory.rust);
    expect(darkTheme.colors.sendbackText).toBe(quietFactory.tangerine);
  });

  it("swaps ground, panel, and neutral text between themes", () => {
    expect(lightTheme.colors.surface0).toBe(quietFactory.light.ground);
    expect(lightTheme.colors.surfaceWorkspace).toBe(quietFactory.light.ground);
    expect(lightTheme.colors.surfaceSidebar).toBe(quietFactory.light.panel);
    expect(lightTheme.colors.foreground).toBe(quietFactory.light.text);
    expect(lightTheme.colors.foregroundMuted).toBe(quietFactory.light.body);
    expect(lightTheme.colors.border).toBe(quietFactory.light.hairline);
    expect(THEME_OPTIONS.find((option) => option.name === "light")).toMatchObject({
      swatch: quietFactory.lemon,
    });
    expect(THEME_OPTIONS.find((option) => option.name === "dark")).toMatchObject({
      swatch: quietFactory.ink,
    });
    expect(darkTheme.colors.surface0).toBe(quietFactory.dark.ground);
    expect(darkTheme.colors.surface2).toBe(quietFactory.dark.panel);
    expect(darkTheme.colors.foreground).toBe(quietFactory.dark.text);
    expect(darkTheme.colors.foregroundMuted).toBe(quietFactory.dark.body);
    expect(darkTheme.colors.border).toBe(quietFactory.dark.hairline);
  });

  it("keeps Ink readable on Lemon and on Tangerine", () => {
    expect(contrastRatio(quietFactory.ink, quietFactory.lemon)).toBeGreaterThanOrEqual(7);
    expect(contrastRatio(quietFactory.ink, quietFactory.tangerine)).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps passive sheet handles visible on neutral sheets in light and dark", () => {
    for (const currentTheme of [lightTheme, darkTheme]) {
      expect(
        contrastRatio(currentTheme.colors.foregroundExtraMuted, currentTheme.colors.surface0),
      ).toBeGreaterThanOrEqual(3);
      expect(
        contrastRatio(currentTheme.colors.foregroundExtraMuted, currentTheme.colors.surface2),
      ).toBeGreaterThanOrEqual(3);
    }
  });

  it("provides fixed semantic text colors for the dark Factory terminal", () => {
    for (const currentTheme of [lightTheme, darkTheme]) {
      expect(currentTheme.colors.statusOnDarkSuccess).toBe("#77D88A");
      expect(currentTheme.colors.statusOnDarkWarning).toBe("#FFD166");
      expect(currentTheme.colors.statusOnDarkDanger).toBe("#FF8A80");
    }
  });

  it("keeps verified and send-back apart from Ink in grayscale", () => {
    const lightGround = relativeLuminance(quietFactory.light.ground);
    const darkGround = relativeLuminance(quietFactory.dark.ground);
    const ink = relativeLuminance(quietFactory.ink);
    const lemon = relativeLuminance(quietFactory.lemon);
    const lightSendBack = relativeLuminance(quietFactory.light.sendbackText);
    const darkSendBack = relativeLuminance(quietFactory.dark.sendbackText);
    expect(Math.abs(lemon - lightGround)).toBeGreaterThan(0.2);
    expect(Math.abs(lemon - darkGround)).toBeGreaterThan(0.3);
    expect(Math.abs(lightSendBack - ink)).toBeGreaterThan(0.05);
    expect(Math.abs(darkSendBack - ink)).toBeGreaterThan(0.05);
    expect(Math.abs(lemon - lightSendBack)).toBeGreaterThan(0.2);
    expect(Math.abs(lemon - darkSendBack)).toBeGreaterThan(0.2);
  });

  it("keeps product elevation off in both themes", () => {
    expect(lightTheme.shadow.md.elevation).toBe(0);
    expect(lightTheme.shadow.md.shadowColor).toBe("transparent");
    expect(darkTheme.shadow.md.elevation).toBe(0);
    expect(darkTheme.shadow.md.shadowColor).toBe("transparent");
    expect(lightTheme.borderRadius.md).toBe(8);
    expect(darkTheme.borderRadius.md).toBe(8);
    expect(lightTheme.borderRadius.none).toBe(0);
    expect(darkTheme.borderRadius.none).toBe(0);
    expect(lightTheme.borderRadius.full).toBe(9999);
  });
});

describe("Default light theme", () => {
  it("uses Paper ground, Ink text, and Lemon as the one accent", () => {
    expect(lightTheme.colors.surface0).toBe("#FAFDF7");
    expect(lightTheme.colors.foreground).toBe("#14120D");
    expect(lightTheme.colors.accent).toBe("#F5C518");
    expect(lightTheme.colors.accentForeground).toBe("#14120D");
  });

  it("keeps a dark terminal canvas so ANSI white stays readable", () => {
    expect(lightTheme.colors.terminal.background).toBe("#06202B");
    expect(lightTheme.colors.terminal.white).toBe("#d4d4d8");
    expect(lightTheme.colors.terminal.brightWhite).toBe("#f0f0f2");
  });
});

describe("Default dark theme", () => {
  it("uses Ink ground, Shop panels, and Lemon as the one accent", () => {
    expect(darkTheme.colors.surface0).toBe("#14120D");
    expect(darkTheme.colors.surface2).toBe("#2A2519");
    expect(darkTheme.colors.accent).toBe("#F5C518");
    expect(darkTheme.colors.accentForeground).toBe("#14120D");
  });
});

describe("Black theme", () => {
  it("uses a black application and terminal background", () => {
    expect(darkBlackTheme.colors.surface0).toBe("#000000");
    expect(darkBlackTheme.colors.terminal.background).toBe("#000000");
  });

  it("uses cream as the CTA on black", () => {
    expect(darkBlackTheme.colors.accent).toBe("#F9F8F6");
    expect(darkBlackTheme.colors.accentForeground).toBe("#000000");
  });

  it("derives sidebar interaction surfaces from the surface scale", () => {
    expect(darkBlackTheme.colors.surfaceSidebar).toBe("#000000");
    expect(darkBlackTheme.colors.surfaceSidebarHover).toBe(darkBlackTheme.colors.surface1);
    expect(darkBlackTheme.colors.surfaceSidebarSelected).toBe(darkBlackTheme.colors.surface2);
  });

  it("keeps ANSI black output readable on its zero-luminance terminal background", () => {
    expect(darkBlackTheme.colors.terminal.black).toBe("#595959");
    expect(darkBlackTheme.colors.terminal.brightBlack).toBe("#8a8a8a");
  });
});

describe("Sidebar interaction surfaces", () => {
  it("uses Ground for hover and keeps selection on Panel", () => {
    expect(lightTheme.colors.surfaceSidebarHover).toBe(quietFactory.light.ground);
    expect(darkTheme.colors.surfaceSidebarHover).toBe(quietFactory.dark.ground);
    expect(lightTheme.colors.surfaceSidebarSelected).toBe(quietFactory.light.panel);
    expect(darkTheme.colors.surfaceSidebarSelected).toBe(quietFactory.dark.panel);
    expect(darkTheme.colors.surfaceWorkspace).toBe(quietFactory.dark.ground);
  });
});

function contrastRatio(foreground: string, background: string): number {
  const lighter = Math.max(relativeLuminance(foreground), relativeLuminance(background));
  const darker = Math.min(relativeLuminance(foreground), relativeLuminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}

function relativeLuminance(hex: string): number {
  const channels = [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16) / 255);
  const [red, green, blue] = channels.map((value) =>
    value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
  );
  return red * 0.2126 + green * 0.7152 + blue * 0.0722;
}
