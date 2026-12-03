import { describe, expect, it } from "vitest";
import type {
  SidebarProjectEntry,
  SidebarWorkspaceEntry,
  SidebarWorkspacePlacement,
} from "@/hooks/use-sidebar-workspaces-list";
import { buildSidebarProjection } from "./sidebar-projection";

function makeWorkspace(
  id: string,
  statusBucket: SidebarWorkspaceEntry["statusBucket"] = "done",
  labels: string[] = [],
  projectViewKey = "project",
) {
  const placement: SidebarWorkspacePlacement = {
    workspaceKey: `srv:${id}`,
    serverId: "srv",
    workspaceId: id,
    projectViewKey,
    projectName: "Project",
    projectKind: "git",
    workspaceKind: "worktree",
    name: id,
  };
  const entry: SidebarWorkspaceEntry = {
    ...placement,
    workspaceDirectory: "",
    workspaceDirectoryLabel: "",
    title: null,
    currentBranch: null,
    statusBucket,
    statusEnteredAt: null,
    archivingAt: null,
    diffStat: null,
    prHint: null,
    archiveHasUncommittedChanges: null,
    archiveUnpushedCommitCount: null,
    scripts: [],
    hasRunningScripts: false,
    labels,
  };
  return { placement, entry };
}

function makeProject(
  workspaces: SidebarWorkspacePlacement[],
  viewKey = "project",
): SidebarProjectEntry {
  return {
    viewKey,
    projectName: "Project",
    projectKind: "git",
    iconWorkingDir: `/repo/${viewKey}`,
    hosts: [
      {
        serverId: "srv",
        projectId: viewKey,
        iconWorkingDir: `/repo/${viewKey}`,
        worktreeSupport: "supported" as const,
      },
    ],
    workspaces,
  };
}

function projectionInput(options?: {
  groupMode?: "project" | "status";
  pinnedCollapsed?: boolean;
}) {
  const pinned = makeWorkspace("pinned", "running");
  const unpinned = makeWorkspace("unpinned", "needs_input");
  return {
    projects: [makeProject([pinned.placement, unpinned.placement])],
    pinnedKeys: {
      pinnedWorkspaceKeys: [pinned.placement.workspaceKey],
      pinnedAtByKey: { [pinned.placement.workspaceKey]: "2026-07-12T12:00:00.000Z" },
    },
    pinnedWorkspaceOrder: [],
    workspaceEntriesByKey: new Map([
      [pinned.entry.workspaceKey, pinned.entry],
      [unpinned.entry.workspaceKey, unpinned.entry],
    ]),
    projectNamesByViewKey: new Map([["project", "Project"]]),
    groupMode: options?.groupMode ?? ("project" as const),
    pinnedCollapsed: options?.pinnedCollapsed ?? false,
    collapsedProjectKeys: new Set<string>(),
    collapsedWorkspaceGroupKeys: new Set<string>(),
  };
}

/**
 * Two projects, one workspace each, both labelled — so every grouping mode puts rows from more
 * than one project on screen, and a mode that asked for fewer icons than it renders would show it.
 */
function twoProjectInput(groupMode: "project" | "status") {
  const first = makeWorkspace("first", "running", ["Urgent"], "project");
  const second = makeWorkspace("second", "needs_input", ["Backend"], "other-project");
  return {
    ...projectionInput({ groupMode }),
    projects: [makeProject([first.placement]), makeProject([second.placement], "other-project")],
    pinnedKeys: { pinnedWorkspaceKeys: [], pinnedAtByKey: {} },
    workspaceEntriesByKey: new Map([
      [first.entry.workspaceKey, first.entry],
      [second.entry.workspaceKey, second.entry],
    ]),
    projectNamesByViewKey: new Map([
      ["project", "Project"],
      ["other-project", "Other project"],
    ]),
  };
}

describe("buildSidebarProjection", () => {
  it("keeps a whitespace-only query identical to the unfiltered projection", () => {
    const input = projectionInput({ groupMode: "status" });
    const unfiltered = buildSidebarProjection(input);

    expect(buildSidebarProjection({ ...input, searchQuery: "  \n  " })).toEqual(unfiltered);
    expect(input.projects[0]?.workspaces.map((workspace) => workspace.workspaceId)).toEqual([
      "pinned",
      "unpinned",
    ]);
  });

  for (const groupMode of ["project", "status"] as const) {
    it(`queries presented Factory names before ${groupMode} rows and shortcuts are built`, () => {
      const first = makeWorkspace("first", "running", [], "first-project");
      const second = makeWorkspace("second", "needs_input", [], "second-project");
      first.entry.title = "Alpha Factory";
      second.entry.title = "Beta Factory";
      const input = {
        ...projectionInput({ groupMode }),
        projects: [
          { ...makeProject([first.placement], "first-project"), projectName: "main" },
          { ...makeProject([second.placement], "second-project"), projectName: "main" },
        ],
        workspaceEntriesByKey: new Map([
          [first.entry.workspaceKey, first.entry],
          [second.entry.workspaceKey, second.entry],
        ]),
        projectNamesByViewKey: new Map([
          ["first-project", "main"],
          ["second-project", "main"],
        ]),
        pinnedKeys: {
          pinnedWorkspaceKeys: [first.entry.workspaceKey],
          pinnedAtByKey: { [first.entry.workspaceKey]: "2026-07-12T12:00:00.000Z" },
        },
      };

      const projection = buildSidebarProjection({ ...input, searchQuery: "  bEtA  " });

      expect(projection.projects.map((project) => project.projectName)).toEqual(["Beta Factory"]);
      expect([...projection.workspaceEntriesByKey.keys()]).toEqual([second.entry.workspaceKey]);
      expect(projection.pinnedGroups.pinnedChats).toEqual([]);
      expect(projection.shortcutModel.shortcutTargets).toEqual([
        { serverId: "srv", workspaceId: "second" },
      ]);
      if (groupMode === "status") {
        expect(
          projection.workspaceGroups.flatMap((group) => group.rows).map((row) => row.workspaceId),
        ).toEqual(["second"]);
      } else {
        expect(
          projection.pinnedGroups.unpinnedProjects
            .flatMap((project) => project.workspaces)
            .map((row) => row.workspaceId),
        ).toEqual(["second"]);
      }
    });
  }

  // The rule that outlived the bug it was written for: a project icon is fetched per project, so
  // whatever a mode groups by, the rows it produces can only reference projects already covered.
  for (const groupMode of ["project", "status"] as const) {
    it(`covers every row ${groupMode} grouping renders with a project icon target`, () => {
      const projection = buildSidebarProjection(twoProjectInput(groupMode));
      const covered = new Set(projection.projectIconTargets.map((target) => target.projectViewKey));

      // Every leading visual the sidebar can paint from this projection: pinned rows, grouped
      // rows, project headers and the rows under them.
      const renderedProjectViewKeys = new Set<string>();
      for (const entry of projection.pinnedGroups.pinnedChats) {
        renderedProjectViewKeys.add(entry.projectViewKey);
      }
      for (const group of projection.workspaceGroups) {
        for (const entry of group.rows) renderedProjectViewKeys.add(entry.projectViewKey);
      }
      for (const project of projection.pinnedGroups.unpinnedProjects) {
        renderedProjectViewKeys.add(project.viewKey);
        for (const entry of project.workspaces) renderedProjectViewKeys.add(entry.projectViewKey);
      }

      expect([...renderedProjectViewKeys].sort()).toEqual(["other-project", "project"]);
      expect([...renderedProjectViewKeys].filter((viewKey) => !covered.has(viewKey))).toEqual([]);
    });
  }

  it("uses one pin-aware projection for project rows and shortcut order", () => {
    const projection = buildSidebarProjection(projectionInput());

    expect(projection.pinnedGroups.pinnedChats.map((entry) => entry.workspaceId)).toEqual([
      "pinned",
    ]);
    const remainingProject = projection.pinnedGroups.unpinnedProjects[0];
    expect(remainingProject?.workspaces.map((entry) => entry.workspaceId)).toEqual(["unpinned"]);
    expect(projection.shortcutModel.shortcutTargets).toEqual([
      { serverId: "srv", workspaceId: "pinned" },
      { serverId: "srv", workspaceId: "unpinned" },
    ]);
  });

  for (const [groupMode, expectedStatusGroups, expectedStatusRows] of [
    ["project", [], []],
    ["status", ["needs_input"], ["selected"]],
  ] as const) {
    it(`keeps a pinned clone when its selected same-directory sibling wins ${groupMode} presentation`, () => {
      const pinned = makeWorkspace("pinned", "running");
      const selected = makeWorkspace("selected", "needs_input");
      const other = makeWorkspace("other", "done");
      const directory = "/Users/k/Factories/factory-20261008-1000-abcd";
      for (const workspace of [pinned, selected, other]) {
        workspace.placement.workspaceDirectory = directory;
        workspace.entry.workspaceDirectory = directory;
      }
      const projection = buildSidebarProjection({
        ...projectionInput({ groupMode }),
        projects: [makeProject([pinned.placement, selected.placement, other.placement])],
        workspaceEntriesByKey: new Map([
          [pinned.entry.workspaceKey, pinned.entry],
          [selected.entry.workspaceKey, selected.entry],
          [other.entry.workspaceKey, other.entry],
        ]),
        selectedWorkspaceKey: selected.entry.workspaceKey,
      });

      expect(projection.pinnedGroups.pinnedChats.map((workspace) => workspace.workspaceId)).toEqual(
        ["pinned"],
      );
      expect(projection.pinnedGroups.unpinnedProjects).toHaveLength(1);
      expect(
        projection.pinnedGroups.unpinnedProjects[0]?.workspaces.map(
          (workspace) => workspace.workspaceId,
        ),
      ).toEqual(["selected"]);
      expect([...projection.workspaceEntriesByKey.keys()]).toEqual([
        pinned.entry.workspaceKey,
        selected.entry.workspaceKey,
      ]);
      expect(projection.shortcutModel.shortcutTargets).toEqual([
        { serverId: "srv", workspaceId: "pinned" },
        { serverId: "srv", workspaceId: "selected" },
      ]);
      expect(projection.workspaceGroups.map((group) => group.key)).toEqual(expectedStatusGroups);
      expect(
        projection.workspaceGroups[0]?.rows.map((workspace) => workspace.workspaceId) ?? [],
      ).toEqual(expectedStatusRows);
    });
  }

  it("keeps pinned chats above status groups and removes them from those groups", () => {
    const projection = buildSidebarProjection(projectionInput({ groupMode: "status" }));

    expect(projection.workspaceGroups.map((group) => group.key)).toEqual(["needs_input"]);
    expect(projection.workspaceGroups[0]?.rows.map((entry) => entry.workspaceId)).toEqual([
      "unpinned",
    ]);
    expect(projection.shortcutModel.shortcutTargets).toEqual([
      { serverId: "srv", workspaceId: "pinned" },
      { serverId: "srv", workspaceId: "unpinned" },
    ]);
  });

  it("does not number pinned chats while the pinned section is collapsed", () => {
    const projection = buildSidebarProjection(
      projectionInput({ groupMode: "status", pinnedCollapsed: true }),
    );

    expect(projection.shortcutModel.shortcutTargets).toEqual([
      { serverId: "srv", workspaceId: "unpinned" },
    ]);
  });

  it("groups Factory projects as running, paused, and completed and greens only running", () => {
    const idle = makeWorkspace("idle", "done", [], "idle-project");
    idle.entry.workspaceDirectory = "/Users/k/work/HealthApp";
    idle.placement.workspaceDirectory = "/Users/k/work/HealthApp";
    const paused = makeWorkspace("paused", "done", [], "paused-project");
    paused.entry.workspaceDirectory = "/Users/k/Factories/factory-20260901-0101-bbbb";
    paused.placement.workspaceDirectory = "/Users/k/Factories/factory-20260901-0101-bbbb";
    const done = makeWorkspace("done", "done", [], "done-project");
    done.entry.workspaceDirectory = "/Users/k/Factories/factory-20260902-0202-cccc";
    done.placement.workspaceDirectory = "/Users/k/Factories/factory-20260902-0202-cccc";
    const tea = makeWorkspace("tea", "done", [], "tea-project");
    tea.entry.workspaceDirectory = "/Users/k/Factories/factory-20260826-1559-e91c";
    tea.placement.workspaceDirectory = "/Users/k/Factories/factory-20260826-1559-e91c";
    const projection = buildSidebarProjection({
      ...projectionInput(),
      projects: [
        makeProject([idle.placement], "idle-project"),
        makeProject([done.placement], "done-project"),
        makeProject([paused.placement], "paused-project"),
        makeProject([tea.placement], "tea-project"),
      ],
      pinnedKeys: { pinnedWorkspaceKeys: [], pinnedAtByKey: {} },
      workspaceEntriesByKey: new Map([
        [idle.entry.workspaceKey, idle.entry],
        [done.entry.workspaceKey, done.entry],
        [paused.entry.workspaceKey, paused.entry],
        [tea.entry.workspaceKey, tea.entry],
      ]),
      projectNamesByViewKey: new Map([
        ["idle-project", "HealthApp"],
        ["done-project", "DoneApp"],
        ["paused-project", "PausedApp"],
        ["tea-project", "TeaTimer"],
      ]),
      occupyingFactories: [
        {
          serverId: "srv",
          factoryId: "factory_tea",
          workspaceId: "tea",
          cwd: "/Users/k/Factories/factory-20260826-1559-e91c",
          name: "TeaTimer",
          status: "running",
        },
        {
          serverId: "srv",
          factoryId: "factory_paused",
          workspaceId: "paused",
          cwd: "/Users/k/Factories/factory-20260901-0101-bbbb",
          name: "PausedApp",
          status: "needs_attention",
        },
      ],
    });

    expect(projection.projects.map((project) => project.viewKey)).toEqual([
      "tea-project",
      "paused-project",
      "done-project",
      "idle-project",
    ]);
    expect(projection.factoryOccupancyGroups.running.map((project) => project.viewKey)).toEqual([
      "tea-project",
    ]);
    expect(projection.factoryOccupancyGroups.paused.map((project) => project.viewKey)).toEqual([
      "paused-project",
    ]);
    expect(projection.factoryOccupancyGroups.completed.map((project) => project.viewKey)).toEqual([
      "done-project",
    ]);
    expect(projection.workspaceEntriesByKey.get("srv:tea")?.statusBucket).toBe("running");
    expect(projection.workspaceEntriesByKey.get("srv:paused")?.statusBucket).toBe("done");
    expect(projection.workspaceEntriesByKey.get("srv:idle")?.statusBucket).toBe("done");
  });
});
