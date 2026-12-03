import { describe, expect, it } from "vitest";
import { classifyProviderReadiness } from "./provider-readiness";

describe("classifyProviderReadiness", () => {
  it("treats a ready provider as non-blocking", () => {
    expect(classifyProviderReadiness({ status: "ready" })).toEqual({
      kind: "ready",
      blocking: false,
    });
  });

  it("shows checking while the host is still loading", () => {
    expect(classifyProviderReadiness({ status: "loading" })).toEqual({
      kind: "checking",
      blocking: false,
    });
  });

  it("lets a quota finding stay non-blocking", () => {
    expect(
      classifyProviderReadiness({
        status: "error",
        error: "Weekly quota is exhausted",
      }),
    ).toEqual({ kind: "quota_limited", blocking: false });
  });

  it("blocks when the required model is missing", () => {
    expect(
      classifyProviderReadiness({
        status: "unavailable",
        error: "Required model is not in the catalog",
      }),
    ).toEqual({ kind: "model_missing", blocking: true });
  });

  it("blocks when login is required", () => {
    expect(
      classifyProviderReadiness({
        status: "error",
        error: "Sign in to Claude before starting",
      }),
    ).toEqual({ kind: "login_required", blocking: true });
  });

  it("does not show a signed-out provider as ready just because its catalog loaded", () => {
    expect(classifyProviderReadiness({ status: "ready", authStatus: "unauthenticated" })).toEqual({
      kind: "login_required",
      blocking: true,
    });
  });
});
