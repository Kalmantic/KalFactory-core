import { describe, expect, it } from "vitest";

import { buildAgyPrintArgs, resolveAgyModeId } from "./launch.js";

describe("buildAgyPrintArgs", () => {
  it("uses accept-edits, skip-permissions, and an attached --print flag", () => {
    expect(
      buildAgyPrintArgs({
        launchArgs: [],
        prompt: "Create SMOKE.md",
        modeId: "accept-edits",
        model: "gemini-3.8-flash-low",
        thinkingOptionId: "low",
      }),
    ).toEqual([
      "--output-format",
      "stream-json",
      "--mode",
      "accept-edits",
      "--dangerously-skip-permissions",
      "--agent",
      "default",
      "--print-timeout",
      "30m",
      "--model",
      "gemini-3.8-flash-low",
      "--effort",
      "low",
      "--print=Create SMOKE.md",
    ]);
  });

  it("resumes with --conversation", () => {
    const args = buildAgyPrintArgs({
      launchArgs: ["--verbose"],
      prompt: "continue",
      conversationId: "conv-9",
    });
    expect(args[0]).toBe("--verbose");
    expect(args).toContain("--conversation");
    expect(args).toContain("conv-9");
  });
});

describe("resolveAgyModeId", () => {
  it("falls back to accept-edits", () => {
    expect(resolveAgyModeId(undefined)).toBe("accept-edits");
    expect(resolveAgyModeId("nope")).toBe("accept-edits");
    expect(resolveAgyModeId("plan")).toBe("plan");
  });
});
