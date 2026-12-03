import { describe, expect, it } from "vitest";
import {
  resolvePrimaryActionKind,
  resolvePrimaryActionTone,
  shouldUseAccentPrimaryAction,
} from "./primary-action";

describe("resolvePrimaryActionTone", () => {
  it("keeps accent as the default for ordinary composers", () => {
    expect(resolvePrimaryActionTone(undefined)).toBe("accent");
    expect(shouldUseAccentPrimaryAction({ ready: true, tone: undefined })).toBe(true);
  });

  it("keeps an explicitly neutral plugin-panel submit out of the accent budget", () => {
    expect(resolvePrimaryActionTone("neutral")).toBe("neutral");
    expect(shouldUseAccentPrimaryAction({ ready: true, tone: "neutral" })).toBe(false);
  });

  it("does not claim accent before an accent-toned submit is ready", () => {
    expect(shouldUseAccentPrimaryAction({ ready: false, tone: "accent" })).toBe(false);
  });
});

describe("resolvePrimaryActionKind", () => {
  it("keeps the empty running composer as send-interrupt by default", () => {
    expect(
      resolvePrimaryActionKind({
        hasSendableContent: false,
        allowEmptySubmit: false,
        isAgentRunning: true,
        isSubmitLoading: false,
        interruptWhenEmpty: true,
      }),
    ).toBe("active");
  });

  it("does not show a stop control on Floor when the box is empty", () => {
    expect(
      resolvePrimaryActionKind({
        hasSendableContent: false,
        allowEmptySubmit: false,
        isAgentRunning: true,
        isSubmitLoading: false,
        interruptWhenEmpty: false,
      }),
    ).toBe("send");
  });

  it("still sends when there is text", () => {
    expect(
      resolvePrimaryActionKind({
        hasSendableContent: true,
        allowEmptySubmit: false,
        isAgentRunning: true,
        isSubmitLoading: false,
        interruptWhenEmpty: false,
      }),
    ).toBe("send");
  });
});
