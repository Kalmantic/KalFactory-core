import { describe, expect, it } from "vitest";

import { parseAgyModelsOutput } from "./catalog.js";

describe("parseAgyModelsOutput", () => {
  it("parses tab-separated model rows and marks the first as default", () => {
    const models = parseAgyModelsOutput(
      [
        "gemini-3.8-flash-high\tGemini 3.8 Flash (High)",
        "gemini-3.8-flash-low\tGemini 3.8 Flash (Low)",
        "claude-sonnet-4-6\tClaude Sonnet 4.6",
      ].join("\n"),
    );

    expect(models).toEqual([
      {
        provider: "agy",
        id: "gemini-3.8-flash-high",
        label: "Gemini 3.8 Flash (High)",
        isDefault: true,
        thinkingOptions: [
          { id: "low", label: "Low", description: "Faster, less reasoning" },
          { id: "medium", label: "Medium", description: "Balanced reasoning", isDefault: true },
          { id: "high", label: "High", description: "Deeper reasoning" },
        ],
        defaultThinkingOptionId: "medium",
      },
      {
        provider: "agy",
        id: "gemini-3.8-flash-low",
        label: "Gemini 3.8 Flash (Low)",
        isDefault: false,
        thinkingOptions: [
          { id: "low", label: "Low", description: "Faster, less reasoning" },
          { id: "medium", label: "Medium", description: "Balanced reasoning", isDefault: true },
          { id: "high", label: "High", description: "Deeper reasoning" },
        ],
        defaultThinkingOptionId: "medium",
      },
      {
        provider: "agy",
        id: "claude-sonnet-4-6",
        label: "Claude Sonnet 4.6",
        isDefault: false,
        thinkingOptions: [
          { id: "low", label: "Low", description: "Faster, less reasoning" },
          { id: "medium", label: "Medium", description: "Balanced reasoning", isDefault: true },
          { id: "high", label: "High", description: "Deeper reasoning" },
        ],
        defaultThinkingOptionId: "medium",
      },
    ]);
  });

  it("skips blank lines and duplicate ids", () => {
    const models = parseAgyModelsOutput("\nfoo\tFoo\n\nfoo\tAgain\nbar\tBar\n");
    expect(models.map((model) => model.id)).toEqual(["foo", "bar"]);
  });
});
