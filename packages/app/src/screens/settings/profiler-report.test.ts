import { describe, expect, it } from "vitest";
import { parseProfilerReport, profilerReportInput, profilerRepoOptions } from "./profiler-report";

describe("parseProfilerReport", () => {
  it("keeps the settings fields and drops anything else", () => {
    const report = parseProfilerReport({
      generatedAt: 1,
      sessions: 2,
      goal: "Stop the loop",
      findings: [
        {
          ruleId: "stuck-loop",
          lens: "practices",
          severity: "high",
          title: "Stuck loop",
          recommendation: "Stop and restate the goal.",
          costLabel: "12 min, 4 times",
          disclaimer: null,
          evidence: ["secret transcript"],
        },
      ],
      warnings: ["skipped one file"],
      transcripts: ["do not keep"],
      html: "<p>Your style</p>",
    });

    expect(report.findings).toEqual([
      {
        ruleId: "stuck-loop",
        lens: "practices",
        severity: "high",
        title: "Stuck loop",
        recommendation: "Stop and restate the goal.",
        costLabel: "12 min, 4 times",
        disclaimer: null,
      },
    ]);
    expect(report.goal).toBe("Stop the loop");
    expect(report.html).toBe("<p>Your style</p>");
    expect("evidence" in report.findings[0]).toBe(false);
    expect("transcripts" in report).toBe(false);
  });
});

describe("profiler report scope", () => {
  it("lists each repository once and only sends a path for one repository", () => {
    expect(
      profilerRepoOptions([
        { projectName: "Beta", iconWorkingDir: "/repo/b" },
        { projectName: "Alpha", iconWorkingDir: "/repo/a" },
        { projectName: "Again", iconWorkingDir: "/repo/a" },
        { projectName: "", iconWorkingDir: "  " },
      ]),
    ).toEqual([
      { name: "Alpha", path: "/repo/a" },
      { name: "Beta", path: "/repo/b" },
    ]);
    expect(profilerReportInput(null)).toEqual({});
    expect(profilerReportInput(" /repo/a ")).toEqual({ cwd: "/repo/a" });
  });
});
