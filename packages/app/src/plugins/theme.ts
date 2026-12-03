import type { PluginTheme } from "@openkals/plugin";
import type { Theme } from "@/styles/theme";

export function toPluginTheme(theme: Theme): PluginTheme {
  return {
    colors: {
      surface0: theme.colors.surface0,
      surface1: theme.colors.surface1,
      border: theme.colors.border,
      foreground: theme.colors.foreground,
      foregroundMuted: theme.colors.foregroundMuted,
      accent: theme.colors.accent,
      accentForeground: theme.colors.accentForeground,
      statusDanger: theme.colors.statusDanger,
      statusSuccess: theme.colors.statusSuccess,
      statusWarning: theme.colors.statusWarning,
      statusOnDarkSuccess: theme.colors.statusOnDarkSuccess,
      statusOnDarkWarning: theme.colors.statusOnDarkWarning,
      statusOnDarkDanger: theme.colors.statusOnDarkDanger,
      surface2: theme.colors.surface2,
      foregroundCaption: theme.colors.foregroundExtraMuted,
      sendbackText: theme.colors.sendbackText,
      sendbackFill: theme.colors.destructive,
    },
    typography: {
      uiFamily: theme.fontFamily.ui,
      dataFamily: theme.fontFamily.mono,
      displayFamily: theme.fontFamily.display,
      baseSize: theme.fontSize.base,
    },
  };
}
