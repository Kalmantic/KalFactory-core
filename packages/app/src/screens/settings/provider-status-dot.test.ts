import { describe, expect, it } from "vitest";
import { providerStatusDotColorRole } from "./provider-status-dot";

describe("providerStatusDotColorRole", () => {
  it.each([
    ["success", "foreground"],
    ["warning", "foregroundMuted"],
    ["danger", "foregroundMuted"],
    ["muted", "foregroundMuted"],
    ["loading", "foregroundMuted"],
  ] as const)("maps %s to %s", (tone, expected) => {
    expect(providerStatusDotColorRole(tone)).toBe(expected);
  });
});
