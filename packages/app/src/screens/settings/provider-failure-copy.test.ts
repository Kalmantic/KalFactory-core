import { describe, expect, it } from "vitest";
import { providerFailureBody, safeProviderFailureReason } from "./provider-failure-copy";

const fallback = "The host did not accept the change.";

describe("safeProviderFailureReason", () => {
  it("keeps a short host reason", () => {
    expect(safeProviderFailureReason(new Error("Host is not connected"), fallback)).toBe(
      "Host is not connected",
    );
  });

  it("replaces a stack with the fallback", () => {
    const error = new Error("boom\n    at patchConfig (providers.ts:1:1)");
    expect(safeProviderFailureReason(error, fallback)).toBe(fallback);
  });
});

describe("providerFailureBody", () => {
  it("states the reason, what stayed, and the next action", () => {
    expect(
      providerFailureBody({
        reason: fallback,
        unchanged: "Claude is unchanged.",
        tryAgain: "Try again.",
      }),
    ).toBe("The host did not accept the change. Claude is unchanged. Try again.");
  });
});
