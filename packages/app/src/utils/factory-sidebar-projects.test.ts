import { describe, expect, it } from "vitest";
import type {
  SidebarProjectEntry,
  SidebarWorkspacePlacement,
} from "@/hooks/sidebar-workspaces-view-model";
import type { FactoryOccupancyProjectGroups } from "./factory-occupancy";
import {
  factoryProjectMatchesFilter,
  factoryRunMatchesFilter,
  factoryProjectStatusLabel,
  projectFactorySidebar,
} from "./factory-sidebar-projects";
import type { FactorySidebarRow } from "./factory-sidebar-summary";

function workspace(projectName: string, workspaceId: string): SidebarWorkspacePlacement {
  return {
    workspaceKey: `host-a:${workspaceId}`,
    serverId: "host-a",
    workspaceId,
    projectViewKey: projectName,
    projectName,
    projectKind: "git",
    workspaceKind: "local_checkout",
    name: projectName,
  };
}

function project(name: string, workspaceId: string): SidebarProjectEntry {
  return {
    viewKey: name,
    projectName: name,
    projectKind: "git",
    iconWorkingDir: `/work/${name}`,
    hosts: [],
    workspaces: [workspace(name, workspaceId)],
  };
}

function groups(
  overrides: Partial<FactoryOccupancyProjectGroups> = {},
): FactoryOccupancyProjectGroups {
  return { running: [], paused: [], completed: [], other: [], ...overrides };
}

function run(overrides: Partial<FactorySidebarRow> = {}): FactorySidebarRow {
  return {
    serverId: "host-a",
    factoryId: "factory_default",
    workspaceId: "ws-default",
    cwd: "/work/default",
    name: "Factory",
    revision: 1,
    status: "running",
    engineAttached: true,
    occupiesSlot: true,
    pendingDecisionId: null,
    pendingDecisionQuestion: null,
    stageLabel: null,
    lastActivityAt: null,
    attentionAgents: [],
    ...overrides,
  };
}

describe("Factory sidebar project projection", () => {
  it("renders one project row when two saved runs share an execution workspace", () => {
    const source = project("LinearFactory", "ws-linear");
    const working = run({ factoryId: "factory_working", workspaceId: "ws-linear" });
    const blocked = run({
      factoryId: "factory_blocked",
      workspaceId: "ws-linear",
      status: "needs_attention",
      occupiesSlot: false,
      pendingDecisionId: "station_failed",
    });

    const result = projectFactorySidebar({
      projects: [source],
      occupancyGroups: groups(),
      rows: [working, blocked],
    });

    expect(result.factories).toHaveLength(1);
    expect(result.factories[0]?.project).toBe(source);
    expect(result.factories[0]?.runs.map((item) => item.factoryId)).toEqual([
      "factory_blocked",
      "factory_working",
    ]);
    expect(factoryProjectStatusLabel(result.factories[0]!)).toBe("Blocked · 2 saved runs");
    expect(result.otherProjects).toEqual([]);
    expect(result.unlinkedRuns).toEqual([]);
  });

  it("does not attach an unbound or mismatched execution workspace to another project", () => {
    const source = project("AvailableProject", "ws-available");
    const unmatched = run({ factoryId: "factory_missing", workspaceId: "ws-missing" });
    const unbound = run({ factoryId: "factory_unbound", workspaceId: null });
    const result = projectFactorySidebar({
      projects: [source],
      occupancyGroups: groups(),
      rows: [unmatched, unbound],
    });

    expect(result.factories).toEqual([]);
    expect(result.otherProjects).toEqual([source]);
    expect(result.unlinkedRuns).toEqual([unmatched, unbound]);
  });

  it("recognizes a saved run in the pinned section without duplicating its project", () => {
    const pinned = workspace("PinnedFactory", "ws-pinned");
    const source = run({ factoryId: "factory_pinned", workspaceId: "ws-pinned" });
    const result = projectFactorySidebar({
      projects: [],
      pinnedWorkspaces: [pinned],
      occupancyGroups: groups(),
      rows: [source],
    });

    expect(result.factories).toEqual([]);
    expect(result.otherProjects).toEqual([]);
    expect(result.unlinkedRuns).toEqual([]);
    expect(factoryRunMatchesFilter(source, "running")).toBe(true);
    expect(
      factoryRunMatchesFilter(
        run({
          factoryId: "factory_blocked",
          workspaceId: "ws-pinned",
          status: "needs_attention",
          pendingDecisionId: "station_failed",
        }),
        "blocked",
      ),
    ).toBe(true);
  });

  it("keeps existing Factory projects without saved-run facts and does not duplicate unrelated projects", () => {
    const existing = project("ExistingFactory", "ws-existing");
    const ordinary = project("OrdinaryProject", "ws-ordinary");
    const result = projectFactorySidebar({
      projects: [existing, ordinary],
      occupancyGroups: groups({ paused: [existing] }),
      rows: [],
    });

    expect(result.factories.map((item) => item.project)).toEqual([existing]);
    expect(result.factories[0]?.leadingRun).toBeNull();
    expect(result.otherProjects).toEqual([ordinary]);
  });

  it("maps attention filters to real decision categories, not sample counts", () => {
    const approvalProject = project("Approval", "ws-approval");
    const blockedProject = project("Blocked", "ws-blocked");
    const workingProject = project("Working", "ws-working");
    const result = projectFactorySidebar({
      projects: [approvalProject, blockedProject, workingProject],
      occupancyGroups: groups(),
      rows: [
        run({
          factoryId: "factory_approval",
          workspaceId: "ws-approval",
          status: "needs_attention",
          pendingDecisionId: "accept_plan",
          occupiesSlot: false,
        }),
        run({
          factoryId: "factory_blocked",
          workspaceId: "ws-blocked",
          status: "needs_attention",
          pendingDecisionId: "station_failed",
          occupiesSlot: false,
        }),
        run({ factoryId: "factory_working", workspaceId: "ws-working" }),
      ],
    });

    const names = (filter: "attention" | "approval" | "blocked" | "running") =>
      result.factories
        .filter((item) => factoryProjectMatchesFilter(item, filter))
        .map((item) => item.project.projectName);
    expect(names("attention")).toEqual(["Blocked", "Approval"]);
    expect(names("approval")).toEqual(["Approval"]);
    expect(names("blocked")).toEqual(["Blocked"]);
    expect(names("running")).toEqual(["Working"]);
  });

  it("distinguishes a detached saved running state from an actively working run", () => {
    const detached = project("Detached", "ws-detached");
    const working = project("Working", "ws-working");
    const result = projectFactorySidebar({
      projects: [detached, working],
      occupancyGroups: groups(),
      rows: [
        run({
          factoryId: "factory_detached",
          workspaceId: "ws-detached",
          engineAttached: false,
          occupiesSlot: false,
        }),
        run({ factoryId: "factory_working", workspaceId: "ws-working" }),
      ],
    });
    const byName = new Map(result.factories.map((item) => [item.project.projectName, item]));

    expect(factoryProjectStatusLabel(byName.get("Detached")!)).toBe("Not attached");
    expect(factoryProjectStatusLabel(byName.get("Working")!)).toBe("Working");
    expect(factoryProjectMatchesFilter(byName.get("Detached")!, "running")).toBe(false);
    expect(factoryProjectMatchesFilter(byName.get("Working")!, "running")).toBe(true);
    expect(result.factories.map((item) => item.project.projectName)).toEqual([
      "Working",
      "Detached",
    ]);
  });

  it("sorts urgent Factory projects before active and completed ones, then by project name", () => {
    const projects = [
      project("ZetaDone", "ws-done"),
      project("BetaApproval", "ws-approval"),
      project("AlphaBlocked", "ws-blocked"),
      project("AardvarkBlocked", "ws-blocked-2"),
      project("GammaWorking", "ws-working"),
    ];
    const result = projectFactorySidebar({
      projects,
      occupancyGroups: groups(),
      rows: [
        run({ factoryId: "factory_done", workspaceId: "ws-done", status: "verified" }),
        run({
          factoryId: "factory_approval",
          workspaceId: "ws-approval",
          status: "needs_attention",
          pendingDecisionId: "accept_plan",
        }),
        run({
          factoryId: "factory_blocked",
          workspaceId: "ws-blocked",
          status: "needs_attention",
          pendingDecisionId: "station_failed",
        }),
        run({
          factoryId: "factory_blocked_two",
          workspaceId: "ws-blocked-2",
          status: "needs_attention",
          pendingDecisionId: "station_failed",
        }),
        run({ factoryId: "factory_working", workspaceId: "ws-working" }),
      ],
    });

    expect(result.factories.map((item) => item.project.projectName)).toEqual([
      "AardvarkBlocked",
      "AlphaBlocked",
      "BetaApproval",
      "GammaWorking",
      "ZetaDone",
    ]);
  });
});
