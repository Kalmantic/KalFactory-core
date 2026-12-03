import { describe, expect, it } from "vitest";
import { buildProjectContextDraft } from "./project-context-draft";

describe("buildProjectContextDraft", () => {
  it.each(["plan", "report"] as const)("seeds a %s draft without attachments", (kind) => {
    expect(buildProjectContextDraft(kind)).toEqual({
      text: expect.stringContaining("Use the current workspace as the project context."),
      attachments: [],
    });
  });

  it("keeps planning as a non-mutating request", () => {
    expect(buildProjectContextDraft("plan").text).toContain("Do not modify files yet.");
  });

  it("requests an evidence-backed progress report before offering an output format", () => {
    const text = buildProjectContextDraft("report").text;
    expect(text).toContain("project progress report in chat first");
    expect(text).toContain("completed, in progress, blocked, and next");
    expect(text).toContain("milestones");
    expect(text).toContain("Maker and Checker");
    expect(text).toContain("Do not invent completion percentages");
    expect(text).toContain("presentation, an Excel spreadsheet, or discuss it in chat");
    expect(text).toContain("Wait for the user's choice before creating an export");
    expect(text).toContain("Do not modify project files");
    expect(text.indexOf("progress report in chat first")).toBeLessThan(
      text.indexOf("presentation, an Excel spreadsheet"),
    );
  });

  it("keeps reports short, scoped, and explicit about conflicting evidence", () => {
    const text = buildProjectContextDraft("report").text;
    expect(text.startsWith("Project progress report\n")).toBe(true);
    expect(text).toContain("300–500 words");
    expect(text).toContain("Limit the entire first response");
    expect(text).toContain("approved workflow's required gates");
    expect(text).toContain("label applicability unverified");
    expect(text).toContain("Factory records bound to this workspace");
    expect(text).toContain("does not prove independent review or final delivery");
    expect(text).toContain("Flag conflicting receipts and decisions as unresolved");
    expect(text).toContain("exact verified links");
    expect(text).toContain("Do not rerun tests or launch background servers");
  });
});
