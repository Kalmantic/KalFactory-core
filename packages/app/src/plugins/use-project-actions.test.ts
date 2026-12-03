import { describe, expect, it } from "vitest";
import { pluginProjectSelections } from "./use-project-actions";

const projects = [
  {
    projectId: "project-pinned",
    projectRootPath: "/work/pinned",
    projectDisplayName: "Pinned",
    projectKind: "git" as const,
  },
  {
    projectId: "project-recent",
    projectRootPath: "/work/recent",
    projectDisplayName: "Recent",
    projectKind: "git" as const,
  },
  {
    projectId: "project-legacy",
    projectRootPath: "/work/legacy",
    projectDisplayName: "Legacy",
    projectKind: "directory" as const,
  },
];

describe("plugin project selection pin facts", () => {
  it("projects a pinned child workspace onto its project without pinning another project", () => {
    const result = pluginProjectSelections(projects, [
      { projectId: "project-pinned", pinnedAt: "2026-10-08T15:00:00.000Z" },
      { projectId: "project-pinned", pinnedAt: null },
      { projectId: "project-recent", pinnedAt: null },
    ]);

    expect(result.map((item) => [item.projectId, item.hasPinnedWorkspace])).toEqual([
      ["project-legacy", false],
      ["project-recent", false],
      ["project-pinned", true],
    ]);
  });

  it("does not classify a legacy unknown pin field as unpinned", () => {
    const result = pluginProjectSelections(projects, [
      { projectId: "project-legacy" },
      { projectId: "project-recent", pinnedAt: null },
      { projectId: "project-pinned", pinnedAt: null },
    ]);
    const legacy = result.find((item) => item.projectId === "project-legacy");
    expect(legacy).not.toHaveProperty("hasPinnedWorkspace");
    expect(result.find((item) => item.projectId === "project-recent")?.hasPinnedWorkspace).toBe(
      false,
    );
  });

  it("treats an explicit pin as authoritative even when another child has a legacy field", () => {
    const result = pluginProjectSelections(projects, [
      { projectId: "project-pinned" },
      { projectId: "project-pinned", pinnedAt: "2026-10-08T15:00:00.000Z" },
    ]);
    expect(result.find((item) => item.projectId === "project-pinned")?.hasPinnedWorkspace).toBe(
      true,
    );
  });
});
