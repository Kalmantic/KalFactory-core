import { describe, expect, it } from "vitest";

import { markStage, noteModelMs, readBottleneck } from "./bottleneck.js";

describe("readBottleneck", () => {
  it("names a captcha wait", () => {
    markStage("run-a", "setup", 1_000);
    const hit = readBottleneck("run-a", {
      checkpoint: "blocked",
      stage: "setup",
      error: null,
      now: 4_000,
    });
    expect(hit.line).toContain("Waiting on you: captcha");
  });

  it("names a slow model", () => {
    noteModelMs(40_000);
    const hit = readBottleneck("run-b", {
      checkpoint: null,
      stage: "build",
      error: null,
      now: 2_000,
    });
    expect(hit.line).toContain("40s");
  });
});
