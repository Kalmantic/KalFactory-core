import { describe, expect, it } from "vitest";
import { darkTheme, lightTheme } from "@/styles/theme";
import { getMeterColors } from "./context-window-meter";

describe.each([
  ["light", lightTheme],
  ["dark", darkTheme],
] as const)("context-window meter colors in %s mode", (_mode, theme) => {
  it.each([
    [0, "foregroundMuted"],
    [69.99, "foregroundMuted"],
    [70, "warning"],
    [90, "warning"],
    [90.01, "danger"],
    [100, "danger"],
  ] as const)("maps %s percent to the %s ring role", (percentage, role) => {
    const expectedProgress = {
      foregroundMuted: theme.colors.foregroundMuted,
      warning: theme.colors.palette.amber[500],
      danger: theme.colors.statusDanger,
    }[role];

    expect(getMeterColors(percentage, theme)).toEqual({
      progress: expectedProgress,
      track: theme.colors.surface3,
    });
  });

  it("does not spend the Tangerine confirmation fill on the >90% status ring", () => {
    expect(getMeterColors(95, theme).progress).not.toBe(theme.colors.destructive);
  });
});
