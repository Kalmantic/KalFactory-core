import { describe, expect, it } from "vitest";
import { detectRunMode, isFactoryRunMode, RUN_MODES } from "./run-mode";

const REMOTE = "https://github.com/acme/repo.git";

describe("run mode detection", () => {
  it("keeps an ordinary conversation an agent conversation", () => {
    expect(detectRunMode({ text: "explain this function" })).toBe("agent");
    expect(detectRunMode({ text: "build the project" })).toBe("agent");
    expect(detectRunMode({ text: "make the tests pass" })).toBe("agent");
  });

  it("reads a pasted pull request as a pull request run", () => {
    expect(
      detectRunMode({
        text: "fix the checkout https://github.com/acme/repo/pull/12",
        remoteUrl: REMOTE,
      }),
    ).toBe("pr");
  });

  it("reads an already resolved pull request attachment as a pull request run", () => {
    expect(detectRunMode({ text: "finish this one", hasPullRequestAttachment: true })).toBe("pr");
  });

  it("reads an explicit build request as a Factory run", () => {
    expect(detectRunMode({ text: "build me an app that tracks daily wins" })).toBe("factory");
    expect(detectRunMode({ text: "create a product for music teachers" })).toBe("factory");
  });

  it("knows which modes start a run", () => {
    expect(RUN_MODES).toEqual(["agent", "factory", "pr"]);
    expect(isFactoryRunMode("agent")).toBe(false);
    expect(isFactoryRunMode("factory")).toBe(true);
    expect(isFactoryRunMode("pr")).toBe(true);
  });
});
