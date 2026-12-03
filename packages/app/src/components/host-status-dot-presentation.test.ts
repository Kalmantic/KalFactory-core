import { describe, expect, it } from "vitest";
import { hostStatusDotPresentation } from "./host-status-dot-presentation";

describe("hostStatusDotPresentation", () => {
  it.each([
    ["online", { kind: "filled", colorRole: "foreground", label: "Online" }],
    ["connecting", { kind: "filled", colorRole: "foregroundMuted", label: "Connecting" }],
    ["offline", { kind: "ring", colorRole: "foregroundMuted", label: "Offline" }],
    ["idle", { kind: "ring", colorRole: "foregroundMuted", label: "Idle" }],
    ["error", { kind: "error", colorRole: "foregroundMuted", label: "Error" }],
  ] as const)("maps %s to an accessible neutral marker", (status, expected) => {
    expect(hostStatusDotPresentation(status)).toEqual(expected);
  });
});
