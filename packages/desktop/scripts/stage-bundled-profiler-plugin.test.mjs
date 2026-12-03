import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  profilerRuntimeFiles,
  resolveAidaSource,
  resolveProfilerSource,
} from "./stage-bundled-profiler-plugin.mjs";

describe("resolveAidaSource", () => {
  const repoRoot = path.resolve("/tmp", "openKals-release");

  it("keeps the sibling checkout as the default", () => {
    expect(resolveAidaSource(repoRoot, {})).toBe(
      path.resolve(repoRoot, "..", "Software-Factory-Inspector", "packages", "aidascore"),
    );
  });

  it("uses an explicit absolute checkout", () => {
    const source = path.resolve("/tmp", "clean-AIdaScore");
    expect(resolveAidaSource(repoRoot, { OPENKALS_AIDASCORE_SOURCE: source })).toBe(source);
  });

  it.each(["", "../AIdaScore"])("rejects a non-absolute override %j", (source) => {
    expect(() => resolveAidaSource(repoRoot, { OPENKALS_AIDASCORE_SOURCE: source })).toThrow(
      "OPENKALS_AIDASCORE_SOURCE must be an absolute path",
    );
  });
});

describe("packaged Profiler runtime", () => {
  const repoRoot = path.resolve("/tmp", "openKals-release");

  it("uses the sibling Profiler checkout unless a worktree override is provided", () => {
    expect(resolveProfilerSource(repoRoot, {})).toBe(
      path.resolve(repoRoot, "..", "Software-Factory-Inspector"),
    );
    const source = path.resolve("/tmp", "worktree-ProfilerPlugin");
    expect(resolveProfilerSource(repoRoot, { OPENKALS_PROFILER_SOURCE: source })).toBe(source);
    expect(() =>
      resolveProfilerSource(repoRoot, { OPENKALS_PROFILER_SOURCE: "../ProfilerPlugin" }),
    ).toThrow("OPENKALS_PROFILER_SOURCE must be an absolute path");
  });

  it("includes the asynchronous repo analysis modules", () => {
    expect(profilerRuntimeFiles).toEqual(
      expect.arrayContaining([
        "repo-insights.server.ts",
        "repo-insights-store.server.ts",
        "repo-insights-schema.ts",
        "repo-insights.shared.ts",
        "repo-insights-shape.ts",
      ]),
    );
  });
});
