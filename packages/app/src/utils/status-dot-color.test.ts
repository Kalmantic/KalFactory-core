import { describe, expect, it } from "vitest";
import { darkTheme, lightTheme, type Theme } from "@/styles/theme";
import { getStatusDotColor } from "./status-dot-color";

function mappedRoles(theme: Theme) {
  return {
    running: getStatusDotColor({ theme, bucket: "running" }),
    attention: getStatusDotColor({ theme, bucket: "attention" }),
    needsInput: getStatusDotColor({ theme, bucket: "needs_input" }),
    failed: getStatusDotColor({ theme, bucket: "failed" }),
    done: getStatusDotColor({ theme, bucket: "done" }),
    doneInactive: getStatusDotColor({ theme, bucket: "done", showDoneAsInactive: true }),
  };
}

describe.each([
  ["light", lightTheme],
  ["dark", darkTheme],
] as const)("status dot semantic mapping in %s theme", (_name, theme) => {
  it("uses green for live and completed work while preserving warning and failure mappings", () => {
    expect(mappedRoles(theme)).toEqual({
      running: theme.colors.statusSuccess,
      attention: theme.colors.statusSuccess,
      needsInput: theme.colors.statusWarning,
      failed: theme.colors.statusDanger,
      done: null,
      doneInactive: theme.colors.border,
    });
  });

  it("keeps warning and failure markers in their semantic status roles", () => {
    expect(mappedRoles(theme).needsInput).toBe(theme.colors.statusWarning);
    expect(mappedRoles(theme).failed).toBe(theme.colors.statusDanger);
  });

  it("uses semantic status roles instead of the legacy chart and terminal dot palette", () => {
    const values = Object.values(mappedRoles(theme)).filter((value) => value !== null);
    expect(values).toContain(theme.colors.statusSuccess);
    expect(values).not.toContain(theme.colors.statusDotRunning);
    expect(values).not.toContain(theme.colors.statusDotSuccess);
    expect(values).not.toContain(theme.colors.statusDotWarning);
    expect(values).not.toContain(theme.colors.statusDotDanger);
  });
});
