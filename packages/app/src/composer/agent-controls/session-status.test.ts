import { describe, expect, it } from "vitest";
import { formatSessionStatus } from "./session-status";

describe("formatSessionStatus", () => {
  it("shows the provider, model, and cost when a price is known", () => {
    expect(
      formatSessionStatus({
        providerLabel: "Antigravity",
        modelId: "gemini",
        estimatedUsd: 0.02,
      }),
    ).toBe("Antigravity · gemini · ~$0.02");
  });

  it("omits an unknown cost", () => {
    expect(formatSessionStatus({ providerLabel: "Open models", modelId: "llama3.1" })).toBe(
      "Open models · llama3.1",
    );
  });
});
