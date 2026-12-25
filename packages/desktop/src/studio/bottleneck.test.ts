import { describe, expect, it } from "vitest";

import { markStage, noteModelMs, readBottleneck, setLogHold } from "./bottleneck.js";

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

  it("keeps a clone design wait even when another app has a crash", () => {
    setLogHold("Waiting on you: A crash on the app");
    const hit = readBottleneck("run-clone", {
      checkpoint: "design",
      stage: "design",
      error: null,
      now: 2_000,
      ignoreLogHold: true,
    });
    setLogHold(null);
    expect(hit.line).toContain("pick a direction");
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

  it("does not rename a clone build with a leftover slow model", () => {
    noteModelMs(40_000);
    const hit = readBottleneck("run-clone-build", {
      checkpoint: null,
      stage: "build",
      error: null,
      now: 2_000,
      ignoreLogHold: true,
    });
    expect(hit.line).toContain("Working: build");
  });
});
