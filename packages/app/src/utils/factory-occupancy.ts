import type {
  SidebarProjectEntry,
  SidebarWorkspaceEntry,
} from "@/hooks/sidebar-workspaces-view-model";
import { factoryDirectoryKey, isFactoryWorkspacePath } from "@/utils/factory-owned-agent";
import { isFactorySidebarProject } from "@/utils/factory-sidebar";
import type { SidebarStateBucket } from "@/utils/sidebar-agent-state";

export const OCCUPYING_FACTORY_STATUSES = [
  "forming",
  "running",
  "needs_attention",
  "waiting_for_provider",
] as const;

export type OccupyingFactoryStatus = (typeof OCCUPYING_FACTORY_STATUSES)[number];

export const FACTORY_OCCUPANCY_GROUPS = ["running", "paused", "completed"] as const;
export type FactoryOccupancyGroup = (typeof FACTORY_OCCUPANCY_GROUPS)[number];

export const FACTORY_OCCUPANCY_GROUP_LABELS: Record<FactoryOccupancyGroup, string> = {
  running: "Running",
  paused: "Paused",
  completed: "Completed",
};

export interface OccupyingFactoryRef {
  serverId: string;
  factoryId: string;
  workspaceId: string | null;
  cwd: string;
  name: string;
  status: OccupyingFactoryStatus | null;
  occupiesSlot?: boolean;
}

export interface FactoryOccupancyProjectGroups {
  running: SidebarProjectEntry[];
  paused: SidebarProjectEntry[];
  completed: SidebarProjectEntry[];
  other: SidebarProjectEntry[];
}

export function parseOccupyingFactories(output: unknown, serverId: string): OccupyingFactoryRef[] {
  if (!output || typeof output !== "object" || !("occupying" in output)) {
    return [];
  }
  if (!Array.isArray(output.occupying)) {
    return [];
  }
  const occupying: OccupyingFactoryRef[] = [];
  for (const item of output.occupying) {
    const parsed = parseOccupyingFactory(item, serverId);
    if (parsed) {
      occupying.push(parsed);
    }
  }
  return occupying;
}

export function factoryOccupancyGroup(
  status: OccupyingFactoryStatus | null | undefined,
  occupiesSlot?: boolean,
): FactoryOccupancyGroup | null {
  if (status === "running" && occupiesSlot === false) {
    return "paused";
  }
  if (status === "running") {
    return "running";
  }
  if (status === "forming" || status === "waiting_for_provider" || status === "needs_attention") {
    return "paused";
  }
  return null;
}

export function unfinishedFactoryForWorkspace(input: {
  known: boolean;
  occupying: readonly OccupyingFactoryRef[];
  serverId: string;
  workspaceId: string;
  directory?: string | null;
}): boolean | null {
  if (!input.known) return null;
  const directory = input.directory?.trim().replace(/\/+$/, "") ?? "";
  return input.occupying.some((factory) => {
    if (factory.serverId !== input.serverId) return false;
    if (factory.workspaceId === input.workspaceId) return true;
    const cwd = factory.cwd.trim().replace(/\/+$/, "");
    return directory.length > 0 && cwd === directory;
  });
}

export function runningOccupyingFactories(
  occupying: readonly OccupyingFactoryRef[],
): OccupyingFactoryRef[] {
  return occupying.filter(
    (factory) => factory.status === "running" && factory.occupiesSlot !== false,
  );
}

export function overlayOccupyingStatusBucket(
  bucket: SidebarStateBucket | null,
  occupyingStatus: OccupyingFactoryStatus | null | undefined,
  occupiesSlot?: boolean,
): SidebarStateBucket | null {
  if (occupyingStatus !== "running" || occupiesSlot === false) {
    return bucket;
  }
  if (bucket === "needs_input" || bucket === "failed") {
    return bucket;
  }
  return "running";
}

export function overlayProjectStatusBucket(input: {
  bucket: SidebarStateBucket | null;
  enabled: boolean;
  workspaces: readonly {
    workspaceKey: string;
    serverId?: string;
    workspaceId?: string;
    workspaceDirectory?: string;
  }[];
  workspaceEntriesByKey: ReadonlyMap<string, { statusBucket: SidebarStateBucket | null }>;
  occupyingFactories?: readonly OccupyingFactoryRef[];
}): SidebarStateBucket | null {
  if (!input.enabled) {
    return input.bucket;
  }
  const occupying = input.workspaces.some((workspace) => {
    if (input.workspaceEntriesByKey.get(workspace.workspaceKey)?.statusBucket === "running") {
      return true;
    }
    if (!workspace.serverId || !workspace.workspaceId) return false;
    const match = occupyingRefForPlacement(
      {
        serverId: workspace.serverId,
        workspaceId: workspace.workspaceId,
        workspaceDirectory: workspace.workspaceDirectory,
      },
      input.occupyingFactories ?? [],
    );
    return match?.status === "running" && match.occupiesSlot !== false;
  });
  return overlayOccupyingStatusBucket(input.bucket, occupying ? "running" : null);
}

export function sidebarPlacementOccupies(
  placement: {
    serverId: string;
    workspaceId: string;
    workspaceDirectory?: string | null;
  },
  occupying: readonly OccupyingFactoryRef[],
): boolean {
  return occupyingStatusForPlacement(placement, occupying) !== null;
}

export function occupyingStatusForPlacement(
  placement: {
    serverId: string;
    workspaceId: string;
    workspaceDirectory?: string | null;
  },
  occupying: readonly OccupyingFactoryRef[],
): OccupyingFactoryStatus | null {
  return occupyingRefForPlacement(placement, occupying)?.status ?? null;
}

export function groupFactoryOccupancyProjects(
  projects: readonly SidebarProjectEntry[],
  occupying: readonly OccupyingFactoryRef[],
): FactoryOccupancyProjectGroups {
  const groups: FactoryOccupancyProjectGroups = {
    running: [],
    paused: [],
    completed: [],
    other: [],
  };
  for (const project of projects) {
    const match = occupyingRefForProject(project, occupying);
    const group = factoryOccupancyGroup(match?.status, match?.occupiesSlot);
    if (group === "running") {
      groups.running.push(project);
      continue;
    }
    if (group === "paused") {
      groups.paused.push(project);
      continue;
    }
    if (
      isFactorySidebarProject(project) ||
      (project.pinnedOnlyStatusCue && isFactoryWorkspacePath(project.iconWorkingDir))
    ) {
      groups.completed.push(project);
      continue;
    }
    groups.other.push(project);
  }
  return groups;
}

export function flattenFactoryOccupancyGroups(
  groups: FactoryOccupancyProjectGroups,
): SidebarProjectEntry[] {
  return [...groups.running, ...groups.paused, ...groups.completed, ...groups.other];
}

export function applyOccupyingFactoriesToSidebar(input: {
  projects: readonly SidebarProjectEntry[];
  workspaceEntriesByKey: ReadonlyMap<string, SidebarWorkspaceEntry>;
  occupying: readonly OccupyingFactoryRef[];
}): {
  projects: SidebarProjectEntry[];
  workspaceEntriesByKey: Map<string, SidebarWorkspaceEntry>;
  factoryOccupancyGroups: FactoryOccupancyProjectGroups;
} {
  const workspaceEntriesByKey = overlayOccupyingWorkspaceEntries(
    input.workspaceEntriesByKey,
    input.occupying,
  );
  const factoryOccupancyGroups = groupFactoryOccupancyProjects(input.projects, input.occupying);
  return {
    projects: flattenFactoryOccupancyGroups(factoryOccupancyGroups),
    workspaceEntriesByKey,
    factoryOccupancyGroups,
  };
}

function overlayOccupyingWorkspaceEntries(
  entries: ReadonlyMap<string, SidebarWorkspaceEntry>,
  occupying: readonly OccupyingFactoryRef[],
): Map<string, SidebarWorkspaceEntry> {
  if (occupying.length === 0) {
    return new Map(entries);
  }
  let changed = false;
  const next = new Map<string, SidebarWorkspaceEntry>();
  for (const [key, entry] of entries) {
    const occupyingRef = occupyingRefForPlacement(entry, occupying);
    const statusBucket = overlayOccupyingStatusBucket(
      entry.statusBucket,
      occupyingRef?.status,
      occupyingRef?.occupiesSlot,
    );
    if (statusBucket === entry.statusBucket) {
      next.set(key, entry);
      continue;
    }
    changed = true;
    next.set(key, { ...entry, statusBucket: statusBucket ?? entry.statusBucket });
  }
  return changed ? next : new Map(entries);
}

function occupyingRefForProject(
  project: SidebarProjectEntry,
  occupying: readonly OccupyingFactoryRef[],
): OccupyingFactoryRef | null {
  for (const workspace of project.pinnedOnlyStatusCue
    ? (project.statusWorkspaces ?? [])
    : project.workspaces) {
    const match = occupyingRefForPlacement(workspace, occupying);
    if (match) {
      return match;
    }
  }
  return null;
}

function occupyingRefForPlacement(
  placement: {
    serverId: string;
    workspaceId: string;
    workspaceDirectory?: string | null;
  },
  occupying: readonly OccupyingFactoryRef[],
): OccupyingFactoryRef | null {
  for (const factory of occupying) {
    if (occupyingMatchesPlacement(factory, placement)) {
      return factory;
    }
  }
  return null;
}

function occupyingMatchesPlacement(
  factory: OccupyingFactoryRef,
  placement: {
    serverId: string;
    workspaceId: string;
    workspaceDirectory?: string | null;
  },
): boolean {
  if (factory.serverId !== placement.serverId) {
    return false;
  }
  if (factory.workspaceId && factory.workspaceId === placement.workspaceId) {
    return true;
  }
  const factoryKey = factoryDirectoryKey(factory.cwd);
  const placementKey = factoryDirectoryKey(placement.workspaceDirectory);
  if (factoryKey && placementKey && factoryKey === placementKey) {
    return true;
  }
  return trimDirectory(factory.cwd) === trimDirectory(placement.workspaceDirectory);
}

function parseOccupyingFactory(item: unknown, serverId: string): OccupyingFactoryRef | null {
  if (!item || typeof item !== "object") {
    return null;
  }
  if (!("factoryId" in item) || typeof item.factoryId !== "string" || item.factoryId.length === 0) {
    return null;
  }
  if (!("cwd" in item) || typeof item.cwd !== "string" || item.cwd.length === 0) {
    return null;
  }
  if (!("name" in item) || typeof item.name !== "string" || item.name.trim().length === 0) {
    return null;
  }
  const workspaceId =
    "workspaceId" in item && typeof item.workspaceId === "string" && item.workspaceId.length > 0
      ? item.workspaceId
      : null;
  const occupiesSlot =
    "occupiesSlot" in item && typeof item.occupiesSlot === "boolean"
      ? item.occupiesSlot
      : undefined;
  return {
    serverId,
    factoryId: item.factoryId,
    workspaceId,
    cwd: item.cwd,
    name: item.name.trim(),
    status: parseOccupyingStatus("status" in item ? item.status : null),
    ...(occupiesSlot === undefined ? {} : { occupiesSlot }),
  };
}

function parseOccupyingStatus(value: unknown): OccupyingFactoryStatus | null {
  if (typeof value !== "string") {
    return null;
  }
  for (const status of OCCUPYING_FACTORY_STATUSES) {
    if (status === value) {
      return status;
    }
  }
  return null;
}

function trimDirectory(directory: string | null | undefined): string | null {
  if (!directory) {
    return null;
  }
  const trimmed = directory.replace(/[\\/]+$/, "");
  return trimmed.length > 0 ? trimmed : null;
}
