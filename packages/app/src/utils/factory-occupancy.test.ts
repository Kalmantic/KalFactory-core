import { describe, expect, it } from "vitest";
import type {
  SidebarProjectEntry,
  SidebarWorkspaceEntry,
} from "@/hooks/sidebar-workspaces-view-model";
import {
  applyOccupyingFactoriesToSidebar,
  FACTORY_OCCUPANCY_GROUP_LABELS,
  factoryOccupancyGroup,
  overlayOccupyingStatusBucket,
  overlayProjectStatusBucket,
  parseOccupyingFactories,
  runningOccupyingFactories,
  sidebarPlacementOccupies,
  unfinishedFactoryForWorkspace,
} from "./factory-occupancy";

const FACTORY_DIR = "/Users/k/Factories/factory-20260826-1559-e91c";
const PAUSED_DIR = "/Users/k/Factories/factory-20260901-0101-bbbb";
const DONE_DIR = "/Users/k/Factories/factory-20260902-0202-cccc";
const OTHER_DIR = "/Users/k/work/HealthApp";

function entry(
  id: string,
  directory: string,
  overrides: Partial<SidebarWorkspaceEntry> = {},
): SidebarWorkspaceEntry {
  return {
    workspaceKey: `srv:${id}`,
    serverId: "srv",
    workspaceId: id,
    projectViewKey: `project-${id}`,
    projectName: id,
    projectKind: "directory",
    workspaceKind: "directory",
    name: id,
    workspaceDirectory: directory,
    workspaceDirectoryLabel: directory.split("/").at(-1) ?? directory,
    title: id,
    currentBranch: null,
    statusBucket: "done",
    statusEnteredAt: null,
    archivingAt: null,
    diffStat: null,
    prHint: null,
    archiveHasUncommittedChanges: null,
    archiveUnpushedCommitCount: null,
    scripts: [],
    hasRunningScripts: false,
    labels: [],
    pinnedAt: null,
    ...overrides,
  };
}

function project(id: string, directory: string): SidebarProjectEntry {
  return {
    viewKey: `project-${id}`,
    projectName: id,
    projectKind: "directory",
    iconWorkingDir: directory,
    hosts: [],
    workspaces: [
      {
        workspaceKey: `srv:${id}`,
        serverId: "srv",
        workspaceId: id,
        projectViewKey: `project-${id}`,
        projectName: id,
        projectKind: "directory",
        workspaceKind: "directory",
        name: id,
        workspaceDirectory: directory,
      },
    ],
  };
}

describe("occupying Factories in the sidebar", () => {
  it("groups a pinned-only hidden-sibling cue by live Factory occupancy", () => {
    const visible = project("tea", FACTORY_DIR).workspaces[0]!;
    const hidden = { ...visible, workspaceKey: "srv:hidden", workspaceId: "hidden" };
    const cue: SidebarProjectEntry = {
      ...project("tea", FACTORY_DIR),
      workspaces: [],
      statusWorkspaces: [visible, hidden],
      pinnedOnlyStatusCue: { hiddenWorkspaces: [hidden] },
    };
    const running = {
      serverId: "srv",
      factoryId: "factory_tea",
      workspaceId: "hidden",
      cwd: FACTORY_DIR,
      name: "TeaTimer",
      status: "running" as const,
      occupiesSlot: true,
    };
    const groupsFor = (occupying: (typeof running)[]) =>
      applyOccupyingFactoriesToSidebar({
        projects: [cue],
        workspaceEntriesByKey: new Map(),
        occupying,
      }).factoryOccupancyGroups;
    expect(groupsFor([running]).running).toEqual([cue]);
    expect(groupsFor([{ ...running, occupiesSlot: false }]).paused).toEqual([cue]);
    expect(groupsFor([]).completed).toEqual([cue]);
    expect(
      overlayProjectStatusBucket({
        bucket: "done",
        enabled: true,
        workspaces: cue.statusWorkspaces ?? [],
        workspaceEntriesByKey: new Map(),
        occupyingFactories: [running],
      }),
    ).toBe("running");
    expect(
      overlayProjectStatusBucket({
        bucket: "done",
        enabled: true,
        workspaces: cue.statusWorkspaces ?? [],
        workspaceEntriesByKey: new Map(),
        occupyingFactories: [{ ...running, occupiesSlot: false }],
      }),
    ).toBe("done");
  });
  it("reads occupying status from factory.settings.get", () => {
    expect(
      parseOccupyingFactories(
        {
          ok: true,
          occupying: [
            {
              factoryId: "factory_tea",
              workspaceId: "wks_tea",
              cwd: FACTORY_DIR,
              status: "running",
              name: "TeaTimer",
            },
            {
              factoryId: "factory_paused",
              workspaceId: "wks_paused",
              cwd: PAUSED_DIR,
              status: "needs_attention",
              name: "Paused",
            },
          ],
        },
        "srv",
      ),
    ).toEqual([
      {
        serverId: "srv",
        factoryId: "factory_tea",
        workspaceId: "wks_tea",
        cwd: FACTORY_DIR,
        name: "TeaTimer",
        status: "running",
      },
      {
        serverId: "srv",
        factoryId: "factory_paused",
        workspaceId: "wks_paused",
        cwd: PAUSED_DIR,
        name: "Paused",
        status: "needs_attention",
      },
    ]);
  });

  it("greens only a really running Factory", () => {
    expect(overlayOccupyingStatusBucket("done", "running")).toBe("running");
    expect(overlayOccupyingStatusBucket("attention", "running")).toBe("running");
    expect(overlayOccupyingStatusBucket("done", "needs_attention")).toBe("done");
    expect(overlayOccupyingStatusBucket("done", "waiting_for_provider")).toBe("done");
    expect(overlayOccupyingStatusBucket("done", "forming")).toBe("done");
    expect(overlayOccupyingStatusBucket("needs_input", "running")).toBe("needs_input");
    expect(overlayOccupyingStatusBucket("failed", "running")).toBe("failed");
    expect(overlayOccupyingStatusBucket("done", null)).toBe("done");
    expect(factoryOccupancyGroup("running")).toBe("running");
    expect(factoryOccupancyGroup("needs_attention")).toBe("paused");
    expect(factoryOccupancyGroup("waiting_for_provider")).toBe("paused");
    expect(factoryOccupancyGroup("forming")).toBe("paused");
    expect(FACTORY_OCCUPANCY_GROUP_LABELS.paused).toBe("Paused");
    expect(factoryOccupancyGroup("running", false)).toBe("paused");
    expect(overlayOccupyingStatusBucket("done", "running", false)).toBe("done");
  });

  it("matches occupying Factories by workspace or Factory folder", () => {
    const occupying = parseOccupyingFactories(
      {
        occupying: [
          {
            factoryId: "factory_tea",
            workspaceId: "wks_tea",
            cwd: FACTORY_DIR,
            status: "running",
            name: "TeaTimer",
          },
        ],
      },
      "srv",
    );
    expect(
      sidebarPlacementOccupies(
        { serverId: "srv", workspaceId: "wks_tea", workspaceDirectory: "/other" },
        occupying,
      ),
    ).toBe(true);
    expect(
      sidebarPlacementOccupies(
        { serverId: "srv", workspaceId: "wks_other", workspaceDirectory: FACTORY_DIR },
        occupying,
      ),
    ).toBe(true);
    expect(
      sidebarPlacementOccupies(
        { serverId: "srv", workspaceId: "wks_other", workspaceDirectory: "/tmp/idle" },
        occupying,
      ),
    ).toBe(false);
  });

  it("groups running, paused, and completed Factory projects and greens only running", () => {
    const health = entry("health", OTHER_DIR);
    const paused = entry("paused", PAUSED_DIR);
    const done = entry("done", DONE_DIR);
    const running = entry("tea", FACTORY_DIR);
    const occupying = [
      {
        serverId: "srv",
        factoryId: "factory_tea",
        workspaceId: "tea",
        cwd: FACTORY_DIR,
        name: "TeaTimer",
        status: "running" as const,
        occupiesSlot: true,
      },
      {
        serverId: "srv",
        factoryId: "factory_paused_run",
        workspaceId: "paused",
        cwd: PAUSED_DIR,
        name: "Paused",
        status: "running" as const,
        occupiesSlot: false,
      },
    ];
    const presented = applyOccupyingFactoriesToSidebar({
      projects: [
        project("health", OTHER_DIR),
        project("done", DONE_DIR),
        project("paused", PAUSED_DIR),
        project("tea", FACTORY_DIR),
      ],
      workspaceEntriesByKey: new Map([
        ["srv:health", health],
        ["srv:done", done],
        ["srv:paused", paused],
        ["srv:tea", running],
      ]),
      occupying,
    });

    expect(presented.projects.map((item) => item.viewKey)).toEqual([
      "project-tea",
      "project-paused",
      "project-done",
      "project-health",
    ]);
    expect(presented.factoryOccupancyGroups.running.map((item) => item.viewKey)).toEqual([
      "project-tea",
    ]);
    expect(presented.factoryOccupancyGroups.paused.map((item) => item.viewKey)).toEqual([
      "project-paused",
    ]);
    expect(presented.factoryOccupancyGroups.completed.map((item) => item.viewKey)).toEqual([
      "project-done",
    ]);
    expect(presented.factoryOccupancyGroups.other.map((item) => item.viewKey)).toEqual([
      "project-health",
    ]);
    expect(presented.workspaceEntriesByKey.get("srv:tea")?.statusBucket).toBe("running");
    expect(presented.workspaceEntriesByKey.get("srv:paused")?.statusBucket).toBe("done");
    expect(presented.workspaceEntriesByKey.get("srv:done")?.statusBucket).toBe("done");
    expect(runningOccupyingFactories(occupying).map((factory) => factory.factoryId)).toEqual([
      "factory_tea",
    ]);
    expect(
      overlayProjectStatusBucket({
        bucket: "done",
        enabled: true,
        workspaces: [{ workspaceKey: "srv:tea" }],
        workspaceEntriesByKey: presented.workspaceEntriesByKey,
      }),
    ).toBe("running");
    expect(
      overlayProjectStatusBucket({
        bucket: "done",
        enabled: true,
        workspaces: [{ workspaceKey: "srv:paused" }],
        workspaceEntriesByKey: presented.workspaceEntriesByKey,
      }),
    ).toBe("done");
  });

  it("does not put a working occupying Factory under Paused", () => {
    expect(factoryOccupancyGroup("running", true)).toBe("running");
    expect(factoryOccupancyGroup("running", false)).toBe("paused");
    expect(
      runningOccupyingFactories([
        {
          serverId: "srv",
          factoryId: "factory_work",
          workspaceId: "wks",
          cwd: FACTORY_DIR,
          name: "Working",
          status: "running",
          occupiesSlot: true,
        },
        {
          serverId: "srv",
          factoryId: "factory_detached",
          workspaceId: "wks2",
          cwd: FACTORY_DIR,
          name: "Detached",
          status: "running",
          occupiesSlot: false,
        },
      ]).map((item) => item.factoryId),
    ).toEqual(["factory_work"]);
  });

  it("keeps a permission-waiting Factory under Paused, not Running", () => {
    expect(factoryOccupancyGroup("running", false)).toBe("paused");
    expect(overlayOccupyingStatusBucket("needs_input", "running", false)).toBe("needs_input");
    expect(
      runningOccupyingFactories([
        {
          serverId: "srv",
          factoryId: "factory_permission",
          workspaceId: "wks",
          cwd: FACTORY_DIR,
          name: "Needs permission",
          status: "running",
          occupiesSlot: false,
        },
      ]),
    ).toEqual([]);
  });

  it("does not green a Factory after occupying drops on Stop", () => {
    const tea = entry("tea", FACTORY_DIR, { statusBucket: "done" });
    const presented = applyOccupyingFactoriesToSidebar({
      projects: [project("tea", FACTORY_DIR)],
      workspaceEntriesByKey: new Map([["srv:tea", tea]]),
      occupying: [],
    });
    expect(factoryOccupancyGroup("running", false)).toBe("paused");
    expect(runningOccupyingFactories([])).toEqual([]);
    expect(presented.factoryOccupancyGroups.running).toEqual([]);
    expect(presented.factoryOccupancyGroups.completed.map((item) => item.viewKey)).toEqual([
      "project-tea",
    ]);
    expect(presented.workspaceEntriesByKey.get("srv:tea")?.statusBucket).toBe("done");
  });

  it("greens the titled Factory when occupying workspaceId is a clone on the same slug", () => {
    const occupying = [
      {
        serverId: "srv",
        factoryId: "factory_tea",
        workspaceId: "wks_clone",
        cwd: FACTORY_DIR,
        name: "TeaTimer",
        status: "running" as const,
        occupiesSlot: true,
      },
    ];
    const titled = entry("tea", FACTORY_DIR, { title: "TeaTimer", statusBucket: "done" });
    const presented = applyOccupyingFactoriesToSidebar({
      projects: [project("tea", FACTORY_DIR)],
      workspaceEntriesByKey: new Map([["srv:tea", titled]]),
      occupying,
    });
    expect(presented.factoryOccupancyGroups.running.map((item) => item.viewKey)).toEqual([
      "project-tea",
    ]);
    expect(presented.workspaceEntriesByKey.get("srv:tea")?.statusBucket).toBe("running");
  });
});

describe("unfinishedFactoryForWorkspace", () => {
  const occupying = [
    {
      serverId: "srv",
      factoryId: "factory_tea",
      workspaceId: "wks_tea",
      cwd: FACTORY_DIR,
      name: "TeaTimer",
      status: "running" as const,
    },
  ];

  it("stays unknown until occupancy has loaded, then matches workspace or directory", () => {
    expect(
      unfinishedFactoryForWorkspace({
        known: false,
        occupying,
        serverId: "srv",
        workspaceId: "wks_tea",
      }),
    ).toBeNull();
    expect(
      unfinishedFactoryForWorkspace({
        known: true,
        occupying,
        serverId: "srv",
        workspaceId: "wks_other",
        directory: `${FACTORY_DIR}/`,
      }),
    ).toBe(true);
    expect(
      unfinishedFactoryForWorkspace({
        known: true,
        occupying,
        serverId: "srv",
        workspaceId: "wks_other",
        directory: OTHER_DIR,
      }),
    ).toBe(false);
  });
});
