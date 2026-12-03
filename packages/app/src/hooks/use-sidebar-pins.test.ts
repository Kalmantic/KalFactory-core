import { describe, expect, it } from "vitest";
import type {
  SidebarProjectEntry,
  SidebarWorkspacePlacement,
} from "@/hooks/sidebar-workspaces-view-model";
import { splitPinnedSidebarGroups } from "@/hooks/use-sidebar-pins";

function placement(workspaceKey: string): SidebarWorkspacePlacement {
  return {
    workspaceKey,
    serverId: "s1",
    workspaceId: workspaceKey,
    projectViewKey: "p1",
    projectName: "Project 1",
    projectKind: "git",
    workspaceKind: "worktree",
    name: workspaceKey,
  };
}

function project(projectKey: string, workspaces: SidebarWorkspacePlacement[]): SidebarProjectEntry {
  return {
    viewKey: projectKey,
    projectName: projectKey,
    projectKind: "git",
    iconWorkingDir: "",
    hosts: [],
    workspaces,
  };
}

describe("splitPinnedSidebarGroups", () => {
  it("drops the empty shell when every chat of a project is pinned", () => {
    const only = placement("w1");
    const projects = [project("p1", [only])];
    const result = splitPinnedSidebarGroups({
      projects,
      keys: {
        pinnedWorkspaceKeys: ["w1"],
        pinnedAtByKey: { w1: "2026-01-01T00:00:00Z" },
      },
      pinnedWorkspaceOrder: [],
    });
    expect(result.pinnedChats).toHaveLength(1);
    expect(result.unpinnedProjects).toHaveLength(0);
  });

  it("keeps a project cue when a same-directory sibling is hidden after its visible chat is pinned", () => {
    const visible = placement("visible");
    const hidden = placement("hidden");
    const presented = {
      ...project("p1", [visible]),
      statusWorkspaces: [visible, hidden],
    };

    const result = splitPinnedSidebarGroups({
      projects: [presented],
      keys: {
        pinnedWorkspaceKeys: [visible.workspaceKey],
        pinnedAtByKey: { [visible.workspaceKey]: "2026-01-01T00:00:00Z" },
      },
      pinnedWorkspaceOrder: [],
    });

    expect(result.pinnedChats).toEqual([visible]);
    expect(result.unpinnedProjects).toEqual([
      {
        ...presented,
        workspaces: [],
        pinnedOnlyStatusCue: { hiddenWorkspaces: [hidden] },
      },
    ]);
  });

  it("keeps one project cue when all visible worktrees are pinned but another placement is hidden", () => {
    const first = placement("first");
    const second = placement("second");
    const hidden = placement("hidden");
    const presented = {
      ...project("p1", [first, second]),
      statusWorkspaces: [first, second, hidden],
    };

    const result = splitPinnedSidebarGroups({
      projects: [presented],
      keys: {
        pinnedWorkspaceKeys: [first.workspaceKey, second.workspaceKey],
        pinnedAtByKey: {
          [first.workspaceKey]: "2026-01-01T00:00:00Z",
          [second.workspaceKey]: "2026-01-02T00:00:00Z",
        },
      },
      pinnedWorkspaceOrder: [],
    });

    expect(result.pinnedChats.map((item) => item.workspaceKey)).toEqual([
      second.workspaceKey,
      first.workspaceKey,
    ]);
    expect(result.unpinnedProjects).toEqual([
      {
        ...presented,
        workspaces: [],
        pinnedOnlyStatusCue: { hiddenWorkspaces: [hidden] },
      },
    ]);
  });

  it("keeps a genuinely empty project so its new-workspace row stays reachable", () => {
    const projects = [project("p1", [])];
    const result = splitPinnedSidebarGroups({
      projects,
      keys: { pinnedWorkspaceKeys: [], pinnedAtByKey: {} },
      pinnedWorkspaceOrder: [],
    });
    expect(result.unpinnedProjects).toHaveLength(1);
  });

  it("keeps remaining chats when only some are pinned", () => {
    const projects = [project("p1", [placement("w1"), placement("w2")])];
    const result = splitPinnedSidebarGroups({
      projects,
      keys: {
        pinnedWorkspaceKeys: ["w1"],
        pinnedAtByKey: { w1: "2026-01-01T00:00:00Z" },
      },
      pinnedWorkspaceOrder: [],
    });
    expect(result.pinnedChats.map((w) => w.workspaceKey)).toEqual(["w1"]);
    expect(result.unpinnedProjects[0]?.workspaces.map((w) => w.workspaceKey)).toEqual(["w2"]);
  });

  it("keeps a partially pinned project's hidden siblings for aggregate status without adding a cue-only row", () => {
    const pinned = placement("pinned");
    const remaining = placement("remaining");
    const hidden = placement("hidden");
    const presented = {
      ...project("p1", [pinned, remaining]),
      statusWorkspaces: [pinned, remaining, hidden],
    };

    const result = splitPinnedSidebarGroups({
      projects: [presented],
      keys: {
        pinnedWorkspaceKeys: [pinned.workspaceKey],
        pinnedAtByKey: { [pinned.workspaceKey]: "2026-01-01T00:00:00Z" },
      },
      pinnedWorkspaceOrder: [],
    });

    expect(result.pinnedChats).toEqual([pinned]);
    expect(result.unpinnedProjects).toEqual([{ ...presented, workspaces: [remaining] }]);
  });

  it("orders pinned chats by most-recently-pinned first", () => {
    const projects = [project("p1", [placement("older"), placement("newer")])];
    const result = splitPinnedSidebarGroups({
      projects,
      keys: {
        pinnedWorkspaceKeys: ["older", "newer"],
        pinnedAtByKey: {
          older: "2026-01-01T00:00:00Z",
          newer: "2026-02-01T00:00:00Z",
        },
      },
      pinnedWorkspaceOrder: [],
    });

    expect(result.pinnedChats.map((workspace) => workspace.workspaceKey)).toEqual([
      "newer",
      "older",
    ]);
  });

  it("applies the saved order while keeping a newly pinned chat first", () => {
    const projects = [project("p1", [placement("older"), placement("newer"), placement("new")])];
    const result = splitPinnedSidebarGroups({
      projects,
      keys: {
        pinnedWorkspaceKeys: ["older", "newer", "new"],
        pinnedAtByKey: {
          older: "2026-01-01T00:00:00Z",
          newer: "2026-02-01T00:00:00Z",
          new: "2026-03-01T00:00:00Z",
        },
      },
      pinnedWorkspaceOrder: ["older", "newer"],
    });

    expect(result.pinnedChats.map((workspace) => workspace.workspaceKey)).toEqual([
      "new",
      "older",
      "newer",
    ]);
  });
});
