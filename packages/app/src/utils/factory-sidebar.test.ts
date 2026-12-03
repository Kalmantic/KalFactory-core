import { describe, expect, it } from "vitest";
import type {
  SidebarProjectEntry,
  SidebarWorkspaceEntry,
  SidebarWorkspacePlacement,
} from "@/hooks/sidebar-workspaces-view-model";
import { FACTORY_OWNED_LABEL, FACTORY_ROLE_LABEL } from "@/utils/factory-owned-agent";
import {
  collectFactoryAgentWorkspaceIds,
  factorySidebarStationLabel,
  factoryStationDoing,
  factoryWorkspaceDisplayName,
  FACTORY_APP_NAME,
  FACTORY_SIDEBAR_STAGES,
  listFactoryPinnedAgents,
  listFactoryFloorRecipients,
  listFactoryWatchStations,
  isLiveFactoryStatus,
  parseFactorySnapshotStatus,
  pickFactoryFloorSteerAgent,
  pickFactoryFloorRecipient,
  resolveFactoryFloorComposerKind,
  shouldBindFactoryFloorComposer,
  presentFactorySidebarProjects,
  isFactorySidebarProject,
  applyFactorySeatFacts,
  resolveFactoryWorkspaceLabel,
} from "@/utils/factory-sidebar";

const FACTORY_DIR = "/Users/k/Factories/factory-20260823-1435-eb41";

function placement(id: string, directory = FACTORY_DIR): SidebarWorkspacePlacement {
  return {
    workspaceKey: `srv:${id}`,
    serverId: "srv",
    workspaceId: id,
    projectViewKey: `project-${id}`,
    projectName: "factory-20260823-1435-eb41",
    projectKind: "directory",
    workspaceKind: "directory",
    name: "factory-20260823-1435-eb41",
    workspaceDirectory: directory,
  };
}

function entry(id: string, overrides: Partial<SidebarWorkspaceEntry> = {}): SidebarWorkspaceEntry {
  const base = placement(id);
  return {
    ...base,
    workspaceDirectory: FACTORY_DIR,
    workspaceDirectoryLabel: "factory-20260823-1435-eb41",
    title: null,
    currentBranch: null,
    statusBucket: "running",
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

function project(
  id: string,
  workspaces: SidebarWorkspacePlacement[],
  projectName = "factory-20260823-1435-eb41",
): SidebarProjectEntry {
  return {
    viewKey: `project-${id}`,
    projectName,
    projectKind: "directory",
    iconWorkingDir: FACTORY_DIR,
    hosts: [
      {
        serverId: "srv",
        projectId: `project-${id}`,
        iconWorkingDir: FACTORY_DIR,
        worktreeSupport: "unsupported",
      },
    ],
    workspaces,
  };
}

describe("factory sidebar stations", () => {
  it("keeps Agent Squad as the only stage in the tree", () => {
    expect(FACTORY_SIDEBAR_STAGES).toEqual([{ id: "floor", label: "Agent Squad" }]);
    expect(FACTORY_APP_NAME).toBe("open-Factory");
  });

  it("labels a Factory workspace with the Factory name, not the product name", () => {
    expect(
      resolveFactoryWorkspaceLabel({ title: "FreeLancerToDo", name: "factory-20260826-1313-d865" }),
    ).toBe("FreeLancerToDo");
    expect(factoryWorkspaceDisplayName({ title: null, name: "factory-20260826-1313-d865" })).toBe(
      null,
    );
    expect(
      factoryWorkspaceDisplayName({
        title: null,
        name: "main",
        currentBranch: "main",
      }),
    ).toBe(null);
    expect(
      resolveFactoryWorkspaceLabel({
        title: null,
        name: "main",
        currentBranch: "main",
        workspaceDirectory: FACTORY_DIR,
      }),
    ).toBe(FACTORY_APP_NAME);
    expect(
      resolveFactoryWorkspaceLabel(
        {
          title: null,
          name: "main",
          currentBranch: "main",
          workspaceDirectory: FACTORY_DIR,
        },
        [],
        "openKals",
      ),
    ).toBe("openKals");
  });

  it("labels Watch roles the way the signed-off tree does", () => {
    expect(factorySidebarStationLabel("governor")).toBe("PM Maya");
    expect(factorySidebarStationLabel("design")).toBe("Designer Leah");
    expect(factorySidebarStationLabel("architecture")).toBe("CTO Owen");
  });

  it("uses a short doing line from agent status", () => {
    expect(factoryStationDoing("running")).toBe("working");
    expect(factoryStationDoing("idle")).toBe("waiting");
    expect(factoryStationDoing("error")).toBe("error");
  });

  it("uses engine seat facts so a finished idle station is done, not waiting", () => {
    const stations = listFactoryWatchStations({
      workspaceId: "wks_b",
      workspaceDirectory: FACTORY_DIR,
      agents: [
        {
          id: "gov",
          workspaceId: "wks_a",
          status: "idle",
          cwd: FACTORY_DIR,
          labels: { [FACTORY_OWNED_LABEL]: "factory_1", [FACTORY_ROLE_LABEL]: "governor" },
        },
        {
          id: "design",
          workspaceId: "wks_a",
          status: "idle",
          cwd: FACTORY_DIR,
          labels: { [FACTORY_OWNED_LABEL]: "factory_1", [FACTORY_ROLE_LABEL]: "design" },
        },
      ],
    });
    expect(stations.map((station) => station.doing)).toEqual(["waiting", "waiting", "waiting"]);
    const withFacts = applyFactorySeatFacts(stations, [
      {
        role: "governor",
        doing: "waiting",
        agentId: "gov",
        block:
          "OpenWiki CLI is missing. Accept a knowledge gap so delivery can finish verified_with_gaps?",
      },
      { role: "design", doing: "done", agentId: "design", block: null },
      { role: "architecture", doing: "done", agentId: null, block: null },
    ]);
    expect(withFacts.map((station) => station.doing)).toEqual(["waiting", "done", "done"]);
    expect(withFacts[0]?.block).toContain("OpenWiki");
  });

  it("always lists PM Maya, Designer Leah, and CTO Owen even before those agents exist", () => {
    const stations = listFactoryWatchStations({
      workspaceId: "wks_b",
      workspaceDirectory: FACTORY_DIR,
      agents: [
        {
          id: "product",
          workspaceId: "wks_a",
          status: "running",
          cwd: FACTORY_DIR,
          labels: { [FACTORY_OWNED_LABEL]: "factory_1", [FACTORY_ROLE_LABEL]: "discovery" },
        },
      ],
    });
    expect(stations.map((station) => station.label)).toEqual([
      "PM Maya",
      "Designer Leah",
      "CTO Owen",
    ]);
    expect(stations.map((station) => station.agentId)).toEqual([null, null, null]);
    expect(stations.map((station) => station.doing)).toEqual(["waiting", "waiting", "waiting"]);
    expect(pickFactoryFloorSteerAgent(stations)).toBeNull();
  });

  it("keeps an intake planner out of execution watch lanes", () => {
    const stations = listFactoryWatchStations({
      workspaceId: "wks_a",
      workspaceDirectory: FACTORY_DIR,
      agents: [
        {
          id: "planner",
          workspaceId: "wks_a",
          status: "running",
          cwd: FACTORY_DIR,
          labels: { "openkals.factory.intake-id": "intake_1", [FACTORY_ROLE_LABEL]: "planner" },
        },
      ],
    });

    expect(stations.map((station) => station.agentId)).toEqual([null, null, null]);
  });

  it("keeps PM Maya, Designer Leah, and CTO Owen and hides the rest of the squad", () => {
    const stations = listFactoryWatchStations({
      workspaceId: "wks_b",
      workspaceDirectory: FACTORY_DIR,
      agents: [
        {
          id: "gov",
          workspaceId: "wks_a",
          status: "running",
          cwd: FACTORY_DIR,
          labels: { [FACTORY_OWNED_LABEL]: "factory_1", [FACTORY_ROLE_LABEL]: "governor" },
        },
        {
          id: "design",
          workspaceId: "wks_a",
          status: "running",
          cwd: FACTORY_DIR,
          labels: { [FACTORY_OWNED_LABEL]: "factory_1", [FACTORY_ROLE_LABEL]: "design" },
        },
        {
          id: "cto",
          workspaceId: "wks_a",
          status: "idle",
          cwd: FACTORY_DIR,
          labels: { [FACTORY_OWNED_LABEL]: "factory_1", [FACTORY_ROLE_LABEL]: "architecture" },
        },
        {
          id: "api",
          workspaceId: "wks_a",
          status: "running",
          cwd: FACTORY_DIR,
          labels: { [FACTORY_OWNED_LABEL]: "factory_1", [FACTORY_ROLE_LABEL]: "implementation" },
        },
      ],
    });
    expect(stations.map((station) => station.label)).toEqual([
      "PM Maya",
      "Designer Leah",
      "CTO Owen",
    ]);
    expect(stations[0]?.doing).toBe("working");
    expect(stations[2]?.doing).toBe("waiting");
  });

  it("binds Floor steer to a working station, else any watch agent", () => {
    const stations = listFactoryWatchStations({
      workspaceId: "wks_a",
      workspaceDirectory: FACTORY_DIR,
      agents: [
        {
          id: "gov",
          workspaceId: "wks_a",
          status: "idle",
          cwd: FACTORY_DIR,
          labels: { [FACTORY_OWNED_LABEL]: "factory_1", [FACTORY_ROLE_LABEL]: "governor" },
        },
        {
          id: "design",
          workspaceId: "wks_a",
          status: "running",
          cwd: FACTORY_DIR,
          labels: { [FACTORY_OWNED_LABEL]: "factory_1", [FACTORY_ROLE_LABEL]: "design" },
        },
      ],
    });
    expect(pickFactoryFloorSteerAgent(stations)).toBe("design");
    expect(
      pickFactoryFloorSteerAgent(
        listFactoryWatchStations({
          workspaceId: "wks_a",
          workspaceDirectory: FACTORY_DIR,
          agents: [
            {
              id: "gov",
              workspaceId: "wks_a",
              status: "idle",
              cwd: FACTORY_DIR,
              labels: { [FACTORY_OWNED_LABEL]: "factory_1", [FACTORY_ROLE_LABEL]: "governor" },
            },
          ],
        }),
      ),
    ).toBe("gov");
  });
});

describe("shouldBindFactoryFloorComposer", () => {
  it("mounts the host composer whenever a station agent exists", () => {
    expect(shouldBindFactoryFloorComposer({ agentId: "gov" })).toBe(true);
    expect(shouldBindFactoryFloorComposer({ agentId: null })).toBe(false);
  });

  it("keeps leftover station agents from capturing Send after delivery", () => {
    expect(resolveFactoryFloorComposerKind({ agentId: "gov", startSlotBound: false })).toEqual({
      kind: "bound",
      agentId: "gov",
    });
    expect(resolveFactoryFloorComposerKind({ agentId: "gov", startSlotBound: true })).toEqual({
      kind: "start",
    });
    expect(resolveFactoryFloorComposerKind({ agentId: null, startSlotBound: true })).toEqual({
      kind: "start",
    });
    expect(resolveFactoryFloorComposerKind({ agentId: null, startSlotBound: false })).toEqual({
      kind: "start",
    });
  });

  it("reads live status from factory.snapshot", () => {
    expect(
      parseFactorySnapshotStatus({
        ok: true,
        snapshot: { status: "running" },
      }),
    ).toBe("running");
    expect(parseFactorySnapshotStatus({ ok: true, snapshot: null })).toBeNull();
    expect(isLiveFactoryStatus("waiting_for_provider")).toBe(true);
    expect(isLiveFactoryStatus("verified")).toBe(false);
  });
});

describe("Factory Floor composer recipients", () => {
  it("selects adaptive Maker and Checker roles rather than sidebar placeholder roles", () => {
    const recipients = listFactoryFloorRecipients({
      workspaceId: "wks_current",
      agents: [
        {
          id: "maker",
          workspaceId: "wks_current",
          status: "running",
          labels: { [FACTORY_OWNED_LABEL]: "factory_current", [FACTORY_ROLE_LABEL]: "maker" },
        },
        {
          id: "checker",
          workspaceId: "wks_current",
          status: "idle",
          labels: { [FACTORY_OWNED_LABEL]: "factory_current", [FACTORY_ROLE_LABEL]: "checker" },
        },
      ],
    });

    expect(recipients.map((recipient) => recipient.role)).toEqual(["maker", "checker"]);
    expect(pickFactoryFloorRecipient(recipients)).toBe("maker");
  });

  it("prefers a linked live run and ignores a closed archived run", () => {
    const recipients = listFactoryFloorRecipients({
      workspaceId: "wks_current",
      agents: [
        {
          id: "archived-maker",
          workspaceId: "wks_current",
          status: "closed",
          labels: { [FACTORY_OWNED_LABEL]: "factory_original", [FACTORY_ROLE_LABEL]: "maker" },
        },
        {
          id: "linked-maker",
          workspaceId: "wks_current",
          status: "running",
          labels: { [FACTORY_OWNED_LABEL]: "factory_linked", [FACTORY_ROLE_LABEL]: "maker" },
        },
      ],
    });

    expect(pickFactoryFloorRecipient(recipients)).toBe("linked-maker");
  });

  it("does not bind the Floor to a closed watch station", () => {
    const agents = [
      {
        id: "closed-governor",
        workspaceId: "wks_current",
        status: "closed",
        labels: { [FACTORY_OWNED_LABEL]: "factory_old", [FACTORY_ROLE_LABEL]: "governor" },
      },
    ];
    const stations = listFactoryWatchStations({ workspaceId: "wks_current", agents });
    expect(pickFactoryFloorSteerAgent(stations)).toBeNull();
    expect(
      pickFactoryFloorRecipient(listFactoryFloorRecipients({ workspaceId: "wks_current", agents })),
    ).toBeNull();
  });

  it("never uses a same-directory recipient from a different workspace", () => {
    const recipients = listFactoryFloorRecipients({
      workspaceId: "wks_current",
      agents: [
        {
          id: "wrong-workspace-maker",
          workspaceId: "wks_other",
          status: "running",
          labels: { [FACTORY_OWNED_LABEL]: "factory_other", [FACTORY_ROLE_LABEL]: "maker" },
        },
      ],
    });

    expect(recipients).toEqual([]);
    expect(pickFactoryFloorRecipient(recipients)).toBeNull();
  });

  it("does not guess between multiple all-idle Factory runs", () => {
    const recipients = listFactoryFloorRecipients({
      workspaceId: "wks_current",
      agents: [
        {
          id: "old-idle-maker",
          workspaceId: "wks_current",
          status: "idle",
          labels: { [FACTORY_OWNED_LABEL]: "factory_old", [FACTORY_ROLE_LABEL]: "maker" },
        },
        {
          id: "new-idle-maker",
          workspaceId: "wks_current",
          status: "idle",
          labels: { [FACTORY_OWNED_LABEL]: "factory_new", [FACTORY_ROLE_LABEL]: "maker" },
        },
      ],
    });

    expect(pickFactoryFloorRecipient(recipients)).toBeNull();
  });

  it("still steers a watch station when multiple idle Factory runs block recipient pick", () => {
    const agents = [
      {
        id: "old-idle-governor",
        workspaceId: "wks_current",
        status: "idle",
        labels: { [FACTORY_OWNED_LABEL]: "factory_old", [FACTORY_ROLE_LABEL]: "governor" },
      },
      {
        id: "new-idle-governor",
        workspaceId: "wks_current",
        status: "idle",
        labels: { [FACTORY_OWNED_LABEL]: "factory_new", [FACTORY_ROLE_LABEL]: "governor" },
      },
    ];
    const recipients = listFactoryFloorRecipients({ workspaceId: "wks_current", agents });
    const stations = listFactoryWatchStations({ workspaceId: "wks_current", agents });
    expect(pickFactoryFloorRecipient(recipients)).toBeNull();
    expect(pickFactoryFloorSteerAgent(stations)).toBe("old-idle-governor");
  });
});

describe("listFactoryPinnedAgents", () => {
  it("lists pinned agents in pin order using titles, then role labels", () => {
    const pinned = listFactoryPinnedAgents({
      workspaceId: "wks_a",
      workspaceDirectory: FACTORY_DIR,
      pinnedAgentIds: new Set(["design", "gov"]),
      agents: [
        {
          id: "gov",
          title: null,
          workspaceId: "wks_a",
          status: "running",
          cwd: FACTORY_DIR,
          labels: { [FACTORY_OWNED_LABEL]: "factory_1", [FACTORY_ROLE_LABEL]: "governor" },
        },
        {
          id: "design",
          title: "Leah",
          workspaceId: "wks_a",
          status: "idle",
          cwd: FACTORY_DIR,
          labels: { [FACTORY_OWNED_LABEL]: "factory_1", [FACTORY_ROLE_LABEL]: "design" },
        },
        {
          id: "other",
          title: "Other factory",
          workspaceId: "wks_other",
          status: "running",
          cwd: "/elsewhere",
          labels: { [FACTORY_OWNED_LABEL]: "factory_2" },
        },
      ],
    });
    expect(pinned).toEqual([
      { agentId: "design", label: "Leah", doing: "waiting" },
      { agentId: "gov", label: "PM Maya", doing: "working" },
    ]);
  });
});

describe("presentFactorySidebarProjects", () => {
  it("preserves a genuine empty project without renaming or dropping its host identity", () => {
    const empty = project("empty", [], "Empty project");
    const presented = presentFactorySidebarProjects({
      projects: [empty],
      workspaceEntriesByKey: new Map(),
      projectNamesByViewKey: new Map([[empty.viewKey, empty.projectName]]),
      productName: "openKals",
    });

    expect(presented.projects).toEqual([empty]);
    expect(presented.projects[0]).toBe(empty);
    expect(presented.projects[0]?.hosts).toBe(empty.hosts);
    expect(presented.projectNamesByViewKey.get(empty.viewKey)).toBe("Empty project");
  });

  it("still drops a project whose only workspace is a hidden same-directory clone", () => {
    const source = project("source", [placement("source")], "Source");
    const clone = project("clone", [placement("clone")], "Clone");
    const presented = presentFactorySidebarProjects({
      projects: [source, clone],
      workspaceEntriesByKey: new Map([
        ["srv:source", entry("source")],
        ["srv:clone", entry("clone")],
      ]),
      projectNamesByViewKey: new Map([
        [source.viewKey, source.projectName],
        [clone.viewKey, clone.projectName],
      ]),
      factoryAgentWorkspaceIds: new Set(["source"]),
    });

    expect(presented.projects.map((item) => item.viewKey)).toEqual([source.viewKey]);
  });

  it("keeps hidden same-directory project workspaces available for collapsed status", () => {
    const visible = { ...placement("wks_a"), projectViewKey: "project-shared" };
    const hidden = { ...placement("wks_b"), projectViewKey: "project-shared" };
    const presented = presentFactorySidebarProjects({
      projects: [project("shared", [visible, hidden], "Shared")],
      workspaceEntriesByKey: new Map([
        [visible.workspaceKey, entry("wks_a", { projectViewKey: "project-shared" })],
        [hidden.workspaceKey, entry("wks_b", { projectViewKey: "project-shared" })],
      ]),
      projectNamesByViewKey: new Map([["project-shared", "Shared"]]),
      selectedWorkspaceKey: visible.workspaceKey,
    });

    expect(presented.projects).toHaveLength(1);
    expect(presented.projects[0]?.workspaces.map((workspace) => workspace.workspaceId)).toEqual([
      "wks_a",
    ]);
    expect(
      presented.projects[0]?.statusWorkspaces?.map((workspace) => workspace.workspaceId),
    ).toEqual(["wks_a", "wks_b"]);
    expect([...presented.workspaceEntriesByKey.keys()]).toEqual([visible.workspaceKey]);
  });

  it("retains a pinned clone beside the selected same-directory representative", () => {
    const pinned = { ...placement("wks_a"), projectViewKey: "project-shared" };
    const selected = { ...placement("wks_b"), projectViewKey: "project-shared" };
    const hidden = { ...placement("wks_c"), projectViewKey: "project-shared" };
    const presented = presentFactorySidebarProjects({
      projects: [project("shared", [pinned, selected, hidden], "Shared")],
      workspaceEntriesByKey: new Map([
        [pinned.workspaceKey, entry("wks_a", { projectViewKey: "project-shared" })],
        [selected.workspaceKey, entry("wks_b", { projectViewKey: "project-shared" })],
        [hidden.workspaceKey, entry("wks_c", { projectViewKey: "project-shared" })],
      ]),
      projectNamesByViewKey: new Map([["project-shared", "Shared"]]),
      selectedWorkspaceKey: selected.workspaceKey,
      pinnedWorkspaceKeys: new Set([pinned.workspaceKey]),
    });

    expect(presented.projects).toHaveLength(1);
    expect(presented.projects[0]?.workspaces.map((workspace) => workspace.workspaceId)).toEqual([
      "wks_a",
      "wks_b",
    ]);
    expect(
      presented.projects[0]?.statusWorkspaces?.map((workspace) => workspace.workspaceId),
    ).toEqual(["wks_a", "wks_b", "wks_c"]);
    expect([...presented.workspaceEntriesByKey.keys()]).toEqual([
      pinned.workspaceKey,
      selected.workspaceKey,
    ]);
  });

  it("keeps the selected clone's Factory name when a differently titled sibling is pinned", () => {
    const pinned = placement("wks_a");
    const selected = placement("wks_b");
    const presented = presentFactorySidebarProjects({
      projects: [project("shared", [pinned, selected])],
      workspaceEntriesByKey: new Map([
        [pinned.workspaceKey, entry("wks_a", { title: "Pinned Alpha" })],
        [selected.workspaceKey, entry("wks_b", { title: "Selected Beta" })],
      ]),
      projectNamesByViewKey: new Map([["project-shared", "factory-20260823-1435-eb41"]]),
      selectedWorkspaceKey: selected.workspaceKey,
      pinnedWorkspaceKeys: new Set([pinned.workspaceKey]),
    });

    expect(presented.projects[0]?.projectName).toBe("Selected Beta");
    expect(presented.projectNamesByViewKey.get("project-shared")).toBe("Selected Beta");
  });

  it("collapses same-cwd Factory clones to one row and uses the Factory name", () => {
    const clones = ["wks_a", "wks_b", "wks_c", "wks_d", "wks_e"];
    const placements = clones.map((id) => placement(id));
    const entries = new Map(
      clones.map((id) => [
        `srv:${id}`,
        entry(id, id === "wks_a" ? { title: "HealthApp", name: "HealthApp" } : {}),
      ]),
    );
    const presented = presentFactorySidebarProjects({
      projects: clones.map((id, index) => project(id, [placements[index]!])),
      workspaceEntriesByKey: entries,
      projectNamesByViewKey: new Map(
        clones.map((id) => [`project-${id}`, "factory-20260823-1435-eb41"]),
      ),
      factoryAgentWorkspaceIds: new Set(["wks_a"]),
    });

    expect(presented.projects).toHaveLength(1);
    expect(presented.projects[0]?.projectName).toBe("HealthApp");
    expect(presented.projects[0]?.workspaces.map((workspace) => workspace.workspaceId)).toEqual([
      "wks_a",
    ]);
    expect([...presented.workspaceEntriesByKey.keys()]).toEqual(["srv:wks_a"]);
  });

  it("treats a collapsed Factory directory as one sidebar project", () => {
    expect(isFactorySidebarProject(project("wks_a", [placement("wks_a")], "HealthApp"))).toBe(true);
    expect(
      isFactorySidebarProject(
        project("app", [placement("app", "/Users/k/work/Software-Factory-Core")], "openKals"),
      ),
    ).toBe(false);
  });

  it("keeps the selected clone when the user is already in it", () => {
    const presented = presentFactorySidebarProjects({
      projects: [project("wks_a", [placement("wks_a")]), project("wks_b", [placement("wks_b")])],
      workspaceEntriesByKey: new Map([
        ["srv:wks_a", entry("wks_a")],
        ["srv:wks_b", entry("wks_b")],
      ]),
      projectNamesByViewKey: new Map([
        ["project-wks_a", "factory-20260823-1435-eb41"],
        ["project-wks_b", "factory-20260823-1435-eb41"],
      ]),
      selectedWorkspaceKey: "srv:wks_b",
      factoryAgentWorkspaceIds: new Set(["wks_a"]),
    });

    expect(presented.projects[0]?.workspaces.map((workspace) => workspace.workspaceId)).toEqual([
      "wks_b",
    ]);
  });

  it("labels the selected untitled clone with the sibling Factory name", () => {
    const presented = presentFactorySidebarProjects({
      projects: [project("wks_a", [placement("wks_a")]), project("wks_b", [placement("wks_b")])],
      workspaceEntriesByKey: new Map([
        [
          "srv:wks_a",
          entry("wks_a", { title: "TodoAPP for Designers", name: "TodoAPP for Designers" }),
        ],
        ["srv:wks_b", entry("wks_b", { title: null, name: "main", currentBranch: "main" })],
      ]),
      projectNamesByViewKey: new Map([
        ["project-wks_a", "factory-20260823-1435-eb41"],
        ["project-wks_b", "factory-20260823-1435-eb41"],
      ]),
      selectedWorkspaceKey: "srv:wks_b",
      factoryAgentWorkspaceIds: new Set(["wks_b"]),
    });

    expect(presented.projects[0]?.workspaces.map((workspace) => workspace.workspaceId)).toEqual([
      "wks_b",
    ]);
    expect(presented.projects[0]?.projectName).toBe("TodoAPP for Designers");
    expect(presented.workspaceEntriesByKey.get("srv:wks_b")?.title).toBe("TodoAPP for Designers");
    expect(resolveFactoryWorkspaceLabel(presented.workspaceEntriesByKey.get("srv:wks_b")!)).toBe(
      "TodoAPP for Designers",
    );
  });

  it("collapses same-cwd project clones that are not factory-* dirs", () => {
    const projectDir = "/Users/ananya/Projects/AGAstro";
    const clones = ["wks_a", "wks_b", "wks_c", "wks_d"];
    const presented = presentFactorySidebarProjects({
      projects: clones.map((id) =>
        project(id, [placement(id, projectDir)], id === "wks_a" ? "AGAstro" : "main"),
      ),
      workspaceEntriesByKey: new Map(
        clones.map((id) => [
          `srv:${id}`,
          entry(id, {
            workspaceDirectory: projectDir,
            title: id === "wks_a" ? "AGAstro" : null,
            name: id === "wks_a" ? "AGAstro" : "main",
            currentBranch: "main",
            projectName: id === "wks_a" ? "AGAstro" : "main",
          }),
        ]),
      ),
      projectNamesByViewKey: new Map(
        clones.map((id) => [`project-${id}`, id === "wks_a" ? "AGAstro" : "main"]),
      ),
      factoryAgentWorkspaceIds: new Set(["wks_a"]),
    });

    expect(presented.projects).toHaveLength(1);
    expect(presented.projects[0]?.projectName).toBe("AGAstro");
    expect(presented.projects[0]?.workspaces.map((workspace) => workspace.workspaceId)).toEqual([
      "wks_a",
    ]);
  });

  it("relabels a bare main project row to open-Factory when no sibling title exists", () => {
    const presented = presentFactorySidebarProjects({
      projects: [project("wks_a", [placement("wks_a")], "main")],
      workspaceEntriesByKey: new Map([
        [
          "srv:wks_a",
          entry("wks_a", {
            title: null,
            name: "main",
            currentBranch: "main",
            projectName: "main",
          }),
        ],
      ]),
      projectNamesByViewKey: new Map([["project-wks_a", "main"]]),
    });
    expect(presented.projects[0]?.projectName).toBe(FACTORY_APP_NAME);
  });

  it("uses the selected distribution name for an unnamed Factory project", () => {
    const presented = presentFactorySidebarProjects({
      projects: [project("wks_a", [placement("wks_a")], "main")],
      workspaceEntriesByKey: new Map([
        [
          "srv:wks_a",
          entry("wks_a", {
            title: null,
            name: "main",
            currentBranch: "main",
            projectName: "main",
          }),
        ],
      ]),
      projectNamesByViewKey: new Map([["project-wks_a", "main"]]),
      productName: "openKals",
    });

    expect(presented.projects[0]?.projectName).toBe("openKals");
  });

  it("leaves ordinary workspaces alone", () => {
    const ordinary = placement("app", "/Users/k/work/Software-Factory-Core");
    const projects = [project("app", [ordinary], "openKals")];
    const entries = new Map([
      [
        "srv:app",
        entry("app", {
          workspaceDirectory: "/Users/k/work/Software-Factory-Core",
          name: "openKals",
          title: null,
          projectViewKey: "project-app",
          projectName: "openKals",
        }),
      ],
    ]);
    const presented = presentFactorySidebarProjects({
      projects,
      workspaceEntriesByKey: entries,
      projectNamesByViewKey: new Map([["project-app", "openKals"]]),
    });
    expect(presented.projects).toHaveLength(1);
    expect(presented.projects[0]).toBe(projects[0]);
  });
});

describe("collectFactoryAgentWorkspaceIds", () => {
  it("collects workspaces that own Factory stations", () => {
    expect([
      ...collectFactoryAgentWorkspaceIds([
        {
          workspaceId: "wks_a",
          labels: { [FACTORY_OWNED_LABEL]: "factory_1" },
        },
        { workspaceId: "wks_b", labels: {} },
      ]),
    ]).toEqual(["wks_a"]);
  });
});
