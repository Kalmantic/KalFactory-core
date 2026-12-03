import { describe, expect, it } from "vitest";
import { lightTheme } from "@/styles/theme";
import { toPluginTheme } from "./theme";

describe("toPluginTheme", () => {
  it("maps the app theme into the plugin color tokens", () => {
    expect(lightTheme.fontFamily.ui).toBe("system-ui, sans-serif");
    expect(toPluginTheme(lightTheme).typography?.displayFamily).toBe("Georgia, serif");
    expect(toPluginTheme(lightTheme)).toEqual({
      colors: {
        surface0: lightTheme.colors.surface0,
        surface1: lightTheme.colors.surface1,
        border: lightTheme.colors.border,
        foreground: lightTheme.colors.foreground,
        foregroundMuted: lightTheme.colors.foregroundMuted,
        accent: lightTheme.colors.accent,
        accentForeground: lightTheme.colors.accentForeground,
        statusDanger: lightTheme.colors.statusDanger,
        statusSuccess: lightTheme.colors.statusSuccess,
        statusWarning: lightTheme.colors.statusWarning,
        statusOnDarkSuccess: lightTheme.colors.statusOnDarkSuccess,
        statusOnDarkWarning: lightTheme.colors.statusOnDarkWarning,
        statusOnDarkDanger: lightTheme.colors.statusOnDarkDanger,
        surface2: lightTheme.colors.surface2,
        foregroundCaption: lightTheme.colors.foregroundExtraMuted,
        sendbackText: lightTheme.colors.sendbackText,
        sendbackFill: lightTheme.colors.destructive,
      },
      typography: {
        uiFamily: lightTheme.fontFamily.ui,
        dataFamily: lightTheme.fontFamily.mono,
        displayFamily: lightTheme.fontFamily.display,
        baseSize: lightTheme.fontSize.base,
      },
    });
  });

  it("preserves explicit interface and code fonts while keeping the display role", () => {
    const selectedTheme = {
      ...lightTheme,
      fontFamily: { ...lightTheme.fontFamily, ui: "Instrument Sans", mono: "Menlo" },
    };
    expect(toPluginTheme(selectedTheme).typography).toEqual({
      uiFamily: "Instrument Sans",
      dataFamily: "Menlo",
      displayFamily: "Georgia, serif",
      baseSize: lightTheme.fontSize.base,
    });
  });

  it("forwards a supplied display token rather than recomputing a platform family", () => {
    const suppliedTheme = {
      ...lightTheme,
      fontFamily: { ...lightTheme.fontFamily, display: "Palatino, serif" },
    };
    expect(toPluginTheme(suppliedTheme).typography?.displayFamily).toBe("Palatino, serif");
  });
});
