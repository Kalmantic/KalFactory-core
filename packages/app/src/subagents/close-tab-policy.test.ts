import { describe, expect, it } from "vitest";
import { resolveCloseAgentTabPolicy } from "./close-tab-policy";

describe("resolveCloseAgentTabPolicy", () => {
  it("archives root agents when their tab closes", () => {
    expect(resolveCloseAgentTabPolicy({ parentAgentId: null })).toEqual({
      kind: "archive-on-close",
    });
  });

  it("keeps Factory-owned tab close layout-only", () => {
    expect(
      resolveCloseAgentTabPolicy({
        parentAgentId: null,
        labels: { "openkals.factory.id": "factory_1" },
      }),
    ).toEqual({ kind: "layout-only" });
    expect(
      resolveCloseAgentTabPolicy({
        parentAgentId: null,
        cwd: "/Users/k/Factories/factory-20260823-0252-8b66",
      }),
    ).toEqual({ kind: "layout-only" });
    expect(
      resolveCloseAgentTabPolicy({
        parentAgentId: null,
        labels: { "openkals.factory.intake-id": "intake_1" },
      }),
    ).toEqual({ kind: "layout-only" });
  });

  it("keeps subagent tab close layout-only", () => {
    expect(resolveCloseAgentTabPolicy({ parentAgentId: "parent-agent" })).toEqual({
      kind: "layout-only",
    });
  });

  it("preserves the existing archive fallback when the agent is missing", () => {
    expect(resolveCloseAgentTabPolicy(null)).toEqual({ kind: "archive-on-close" });
    expect(resolveCloseAgentTabPolicy(undefined)).toEqual({ kind: "archive-on-close" });
  });
});
