import type {
  SidebarProjectEntry,
  SidebarWorkspacePlacement,
} from "@/hooks/sidebar-workspaces-view-model";
import type { FactoryOccupancyProjectGroups } from "@/utils/factory-occupancy";
import {
  factorySidebarAttention,
  factorySidebarPriority,
  type FactorySidebarRow,
} from "@/utils/factory-sidebar-summary";

export interface FactorySidebarProject {
  project: SidebarProjectEntry;
  runs: FactorySidebarRow[];
  leadingRun: FactorySidebarRow | null;
}

/** Join saved-run facts to the existing sidebar project projection by execution workspace identity. */
export function projectFactorySidebar(input: {
  projects: readonly SidebarProjectEntry[];
  pinnedWorkspaces?: readonly SidebarWorkspacePlacement[];
  occupancyGroups: FactoryOccupancyProjectGroups;
  rows: readonly FactorySidebarRow[];
}): {
  factories: FactorySidebarProject[];
  otherProjects: SidebarProjectEntry[];
  unlinkedRuns: FactorySidebarRow[];
} {
  const existingFactoryKeys = new Set(
    [
      ...input.occupancyGroups.running,
      ...input.occupancyGroups.paused,
      ...input.occupancyGroups.completed,
    ].map((project) => project.viewKey),
  );
  const runsByWorkspace = new Map<string, FactorySidebarRow[]>();
  for (const row of input.rows) {
    if (!row.workspaceId) continue;
    const key = `${row.serverId}:${row.workspaceId}`;
    const runs = runsByWorkspace.get(key) ?? [];
    runs.push(row);
    runsByWorkspace.set(key, runs);
  }

  const linked = new Set<FactorySidebarRow>();
  for (const workspace of input.pinnedWorkspaces ?? []) {
    for (const row of runsByWorkspace.get(`${workspace.serverId}:${workspace.workspaceId}`) ?? []) {
      linked.add(row);
    }
  }
  const factories: FactorySidebarProject[] = [];
  const otherProjects: SidebarProjectEntry[] = [];
  for (const project of input.projects) {
    const runs = new Set<FactorySidebarRow>();
    for (const workspace of project.workspaces) {
      for (const row of runsByWorkspace.get(`${workspace.serverId}:${workspace.workspaceId}`) ??
        []) {
        runs.add(row);
        linked.add(row);
      }
    }
    if (runs.size === 0 && !existingFactoryKeys.has(project.viewKey)) {
      otherProjects.push(project);
      continue;
    }
    const sortedRuns = [...runs].sort(
      (left, right) =>
        factorySidebarPriority(left) - factorySidebarPriority(right) ||
        right.revision - left.revision ||
        left.factoryId.localeCompare(right.factoryId),
    );
    factories.push({ project, runs: sortedRuns, leadingRun: sortedRuns[0] ?? null });
  }
  factories.sort(
    (left, right) =>
      (left.leadingRun ? factorySidebarPriority(left.leadingRun) : 9) -
        (right.leadingRun ? factorySidebarPriority(right.leadingRun) : 9) ||
      left.project.projectName.localeCompare(right.project.projectName) ||
      left.project.viewKey.localeCompare(right.project.viewKey),
  );
  return {
    factories,
    otherProjects,
    unlinkedRuns: input.rows.filter((row) => !linked.has(row)),
  };
}

export function factoryProjectMatchesFilter(
  item: FactorySidebarProject,
  filter: "all" | "attention" | "approval" | "blocked" | "running",
): boolean {
  return filter === "all" || item.runs.some((run) => factoryRunMatchesFilter(run, filter));
}

export function factoryRunMatchesFilter(
  run: FactorySidebarRow,
  filter: "all" | "attention" | "approval" | "blocked" | "running",
): boolean {
  const attention = factorySidebarAttention(run);
  switch (filter) {
    case "all":
      return true;
    case "attention":
      return attention !== null;
    case "approval":
      return attention === "approval";
    case "blocked":
      return attention === "blocked";
    case "running":
      return (
        run.status === "running" &&
        run.engineAttached &&
        run.occupiesSlot === true &&
        !run.pendingDecisionId
      );
  }
}

export function factoryProjectStatusLabel(item: FactorySidebarProject): string | null {
  const run = item.leadingRun;
  if (!run) return null;
  const attention = factorySidebarAttention(run);
  let status: string;
  if (attention === "approval") status = "Waiting on approval";
  else if (attention === "blocked") status = "Blocked";
  else if (attention === "other") status = "Needs attention";
  else if (run.status === "running") {
    if (run.engineAttached && run.occupiesSlot === true) status = "Working";
    else if (run.occupiesSlot === null) status = "Live status unavailable";
    // Running with no engine: the daemon restarted under it. It is not paused; recent runs
    // re-attach by themselves, older ones wait for Resume.
    else status = run.engineAttached ? "In progress" : "Not attached";
  } else if (run.status === "verified") status = "Verified";
  else if (run.status === "verified_with_gaps") status = "Verified with gaps";
  else if (run.status === "delivered_single_path") status = "Delivered";
  else if (run.status === "archived") status = "Stopped";
  else if (run.status === "failed") status = "Failed";
  else status = "Forming";
  return `${status}${run.stageLabel ? ` · ${run.stageLabel}` : ""}${item.runs.length > 1 ? ` · ${item.runs.length} saved runs` : ""}`;
}

export function factoryProjectStatusTone(
  item: FactorySidebarProject,
): "success" | "warning" | "danger" | "neutral" {
  const run = item.leadingRun;
  if (!run) return "neutral";
  const attention = factorySidebarAttention(run);
  if (run.status === "failed" || attention === "blocked") return "danger";
  if (attention !== null || (run.status === "running" && run.occupiesSlot === false)) {
    return "warning";
  }
  if (
    run.status === "verified" ||
    (run.status === "running" && run.engineAttached && run.occupiesSlot === true)
  ) {
    return "success";
  }
  return "neutral";
}
