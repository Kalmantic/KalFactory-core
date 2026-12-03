import { describe, expect, it } from "vitest";
import {
  canSelectForCleanup,
  countTreeTabs,
  groupWorkspacesByDirectory,
  reorderDirectorySection,
  sectionWorkspaceIds,
  workspacePossiblyUnused,
} from "./workspace-directory-groups";

const directoryOf = (workspace: { directory: string }) => workspace.directory;

describe("groupWorkspacesByDirectory", () => {
  it("keeps three identities under one directory and leaves a unique directory alone", () => {
    const workspaces = [
      { workspaceId: "a", directory: "/repo/", branch: "main", isolation: "local" },
      { workspaceId: "b", directory: "/other", branch: "main", isolation: "local" },
      { workspaceId: "c", directory: "/repo", branch: "codex/pr-418", isolation: "worktree" },
      { workspaceId: "d", directory: "/repo", branch: "codex/old-menu", isolation: "local" },
    ];
    const sections = groupWorkspacesByDirectory(workspaces, directoryOf);
    const group = sections.find((section) => section.kind === "group");
    expect(group?.kind).toBe("group");
    if (group?.kind !== "group") return;
    expect(group.workspaces.map((workspace) => workspace.workspaceId)).toEqual(["a", "c", "d"]);
    expect(group.workspaces.map((workspace) => workspace.branch)).toEqual([
      "main",
      "codex/pr-418",
      "codex/old-menu",
    ]);
    expect(sectionWorkspaceIds(sections).sort()).toEqual(["a", "b", "c", "d"]);
  });

  it("keeps the collapsed group key and the selected id when the list refreshes", () => {
    const first = groupWorkspacesByDirectory(
      [
        { workspaceId: "selected", directory: "/repo" },
        { workspaceId: "other", directory: "/repo" },
      ],
      directoryOf,
    );
    const second = groupWorkspacesByDirectory(
      [
        { workspaceId: "other", directory: "/repo/" },
        { workspaceId: "selected", directory: "/repo" },
      ],
      directoryOf,
    );
    const firstGroup = first.find((section) => section.kind === "group");
    const secondGroup = second.find((section) => section.kind === "group");
    expect(firstGroup?.kind).toBe("group");
    expect(secondGroup?.kind).toBe("group");
    if (firstGroup?.kind === "group" && secondGroup?.kind === "group") {
      expect(firstGroup.key).toBe(secondGroup.key);
    }
    expect(sectionWorkspaceIds(second)).toContain("selected");
  });
});

describe("reorderDirectorySection", () => {
  it("reorders one group without dropping the other workspace", () => {
    const workspaces = [
      { workspaceId: "a", directory: "/repo" },
      { workspaceId: "b", directory: "/other" },
      { workspaceId: "c", directory: "/repo" },
    ];
    const sections = groupWorkspacesByDirectory(workspaces, directoryOf);
    const first = workspaces[0];
    const third = workspaces[2];
    if (!first || !third) throw new Error("fixture");
    const next = reorderDirectorySection(sections, "/repo", [third, first]);
    expect(next.map((workspace) => workspace.workspaceId)).toEqual(["c", "a", "b"]);
  });
});

describe("canSelectForCleanup", () => {
  const idle = {
    runningAgents: 0,
    openTabs: 0,
    activeServices: 0,
    unfinishedFactory: false,
  };

  it("refuses an active workspace and any unknown count", () => {
    expect(canSelectForCleanup({ active: true, facts: idle })).toBe(false);
    expect(workspacePossiblyUnused({ ...idle, openTabs: null })).toBe(false);
  });

  it("counts saved tabs and treats a missing layout as unknown", () => {
    expect(countTreeTabs(null)).toBeNull();
    expect(
      countTreeTabs({
        kind: "group",
        group: {
          children: [
            { kind: "pane", pane: { tabIds: ["a", "b"] } },
            { kind: "pane", pane: { tabIds: ["b", "c"] } },
          ],
        },
      }),
    ).toBe(3);
    expect(countTreeTabs({ kind: "pane", pane: { tabIds: [] } })).toBe(0);
    expect(canSelectForCleanup({ active: false, facts: idle })).toBe(true);
    expect(workspacePossiblyUnused({ ...idle, unfinishedFactory: true })).toBe(false);
  });
});
