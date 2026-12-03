import { describe, expect, it } from "vitest";
import type {
  SidebarProjectEntry,
  SidebarWorkspacePlacement,
} from "./sidebar-workspaces-view-model";
import { splitPinnedSidebarGroups } from "./use-sidebar-pins";

function placement(id: string): SidebarWorkspacePlacement {
  return {
    workspaceKey: `srv:${id}`,
    serverId: "srv",
    workspaceId: id,
    projectViewKey: "project",
    projectName: "Factory",
    projectKind: "directory",
    workspaceKind: "directory",
    name: id,
  };
}

function project(
  workspaces: SidebarWorkspacePlacement[],
  statusWorkspaces?: SidebarWorkspacePlacement[],
): SidebarProjectEntry {
  return {
    viewKey: "project",
    projectName: "Factory",
    projectKind: "directory",
    iconWorkingDir: "/repo",
    hosts: [],
    workspaces,
    statusWorkspaces,
  };
}

function split(projects: SidebarProjectEntry[], pinnedWorkspaceKeys: string[]) {
  return splitPinnedSidebarGroups({
    projects,
    keys: {
      pinnedWorkspaceKeys,
      pinnedAtByKey: Object.fromEntries(
        pinnedWorkspaceKeys.map((key) => [key, "2026-01-01T00:00:00Z"]),
      ),
    },
    pinnedWorkspaceOrder: [],
  });
}

describe("pinned-only project status cue", () => {
  it("retains one cue for distinct hidden same-directory clone placements", () => {
    const visible = placement("visible");
    const hidden = placement("hidden");
    const original = project([visible], [visible, hidden]);
    const result = split([original], [visible.workspaceKey]);
    expect(result.pinnedChats).toEqual([visible]);
    expect(result.unpinnedProjects).toEqual([
      {
        ...original,
        workspaces: [],
        pinnedOnlyStatusCue: { hiddenWorkspaces: [hidden] },
      },
    ]);
  });

  it("retains one cue when multiple visible placements are pinned but one distinct clone is hidden", () => {
    const first = placement("first");
    const second = placement("second");
    const hidden = placement("hidden");
    const original = project([first, second], [first, second, hidden]);
    const result = split([original], [first.workspaceKey, second.workspaceKey]);
    expect(result.pinnedChats).toEqual([first, second]);
    expect(result.unpinnedProjects).toEqual([
      {
        ...original,
        workspaces: [],
        pinnedOnlyStatusCue: { hiddenWorkspaces: [hidden] },
      },
    ]);
  });

  it("drops an ordinary fully pinned project and does not duplicate the visible placement", () => {
    const visible = placement("visible");
    expect(split([project([visible], [visible])], [visible.workspaceKey]).unpinnedProjects).toEqual(
      [],
    );
    expect(split([project([visible])], [visible.workspaceKey]).unpinnedProjects).toEqual([]);
  });

  it("keeps a genuine empty project and does not fabricate a cue", () => {
    const empty = project([]);
    expect(split([empty], []).unpinnedProjects).toEqual([empty]);
  });
});
