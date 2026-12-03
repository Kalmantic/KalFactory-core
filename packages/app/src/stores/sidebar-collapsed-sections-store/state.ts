import { z } from "zod";

/** The one question the sidebar asks of it: is this project collapsed? */
export type ProjectCollapse = Pick<ReadonlySet<string>, "has">;

export interface CollapsedProjectsState {
  /** Projects you opened. Every other project starts collapsed, so a long list stays short. */
  expandedProjectKeys: Set<string>;
  /** Derived from expandedProjectKeys; replaced whenever it changes. */
  collapsedProjectKeys: ProjectCollapse;
  collapsedWorkspaceGroupKeys: Set<string>;
  collapsedPinned: boolean;
}

export interface PersistedCollapsedProjects {
  expandedProjectKeys?: string[];
  collapsedProjectKeys?: string[];
  collapsedWorkspaceGroupKeys?: string[];
  collapsedStatusGroupKeys?: string[];
  collapsedPinned?: boolean;
}

export const PersistedCollapsedProjectsSchema: z.ZodType<PersistedCollapsedProjects> =
  z.strictObject({
    expandedProjectKeys: z.array(z.string()).optional(),
    // COMPAT(sidebarProjectsCollapsedByDefault): added in v2.2.4, remove after 2027-05-09.
    // Read and ignored: projects now start collapsed and only expansions are kept.
    collapsedProjectKeys: z.array(z.string()).optional(),
    // COMPAT(sidebarFactoryStationsList): the list was removed in v2.2.4; remove after 2027-05-09.
    // Read and ignored so an older saved sidebar still loads.
    expandedFactoryWorkspaceKeys: z.array(z.string()).optional(),
    collapsedWorkspaceGroupKeys: z.array(z.string()).optional(),
    // COMPAT(sidebarWorkspaceGroupCollapse): added in v0.4.0, remove after 2027-02-14.
    collapsedStatusGroupKeys: z.array(z.string()).optional(),
    collapsedPinned: z.boolean().optional(),
  });

export function togglePinnedCollapsed(state: CollapsedProjectsState): CollapsedProjectsState {
  return { ...state, collapsedPinned: !state.collapsedPinned };
}

export function projectCollapse(expanded: ReadonlySet<string>): ProjectCollapse {
  return { has: (projectKey) => !expanded.has(projectKey) };
}

function withExpandedProjects<S extends CollapsedProjectsState>(
  state: S,
  expanded: Set<string>,
): S {
  return {
    ...state,
    expandedProjectKeys: expanded,
    collapsedProjectKeys: projectCollapse(expanded),
  };
}

export function toggleProjectCollapsed<S extends CollapsedProjectsState>(
  state: S,
  projectKey: string,
): S {
  const next = new Set(state.expandedProjectKeys);
  if (next.has(projectKey)) {
    next.delete(projectKey);
  } else {
    next.add(projectKey);
  }
  return withExpandedProjects(state, next);
}

export function toggleWorkspaceGroupCollapsed(
  state: CollapsedProjectsState,
  workspaceGroupKey: string,
): CollapsedProjectsState {
  const next = new Set(state.collapsedWorkspaceGroupKeys);
  if (next.has(workspaceGroupKey)) {
    next.delete(workspaceGroupKey);
  } else {
    next.add(workspaceGroupKey);
  }
  return { ...state, collapsedWorkspaceGroupKeys: next };
}

export function setProjectCollapsed<S extends CollapsedProjectsState>(
  state: S,
  projectKey: string,
  collapsed: boolean,
): S {
  const next = new Set(state.expandedProjectKeys);
  if (collapsed) {
    next.delete(projectKey);
  } else {
    next.add(projectKey);
  }
  return withExpandedProjects(state, next);
}

export function serializeCollapsedProjects(state: CollapsedProjectsState): {
  expandedProjectKeys: string[];
  collapsedWorkspaceGroupKeys: string[];
  collapsedPinned: boolean;
} {
  return {
    expandedProjectKeys: Array.from(state.expandedProjectKeys),
    collapsedWorkspaceGroupKeys: Array.from(state.collapsedWorkspaceGroupKeys),
    collapsedPinned: state.collapsedPinned,
  };
}

export function mergePersistedCollapsedProjects<S extends CollapsedProjectsState>(
  persistedValue: unknown,
  current: S,
): S {
  const result = PersistedCollapsedProjectsSchema.safeParse(persistedValue);
  if (!result.success) {
    return current;
  }
  const persisted = result.data;
  const restoredProjects = deserializeCollapsedKeys(
    persisted.expandedProjectKeys ?? Array.from(current.expandedProjectKeys),
  );
  const restoredWorkspaceGroups = deserializeCollapsedKeys(
    persisted.collapsedWorkspaceGroupKeys ??
      persisted.collapsedStatusGroupKeys ??
      Array.from(current.collapsedWorkspaceGroupKeys),
  );
  const restoredPinned = persisted.collapsedPinned ?? current.collapsedPinned;
  if (
    areSetsEqual(current.expandedProjectKeys, restoredProjects) &&
    areSetsEqual(current.collapsedWorkspaceGroupKeys, restoredWorkspaceGroups) &&
    current.collapsedPinned === restoredPinned
  ) {
    return current;
  }
  return {
    ...current,
    expandedProjectKeys: restoredProjects,
    collapsedProjectKeys: projectCollapse(restoredProjects),
    collapsedWorkspaceGroupKeys: restoredWorkspaceGroups,
    collapsedPinned: restoredPinned,
  };
}

function deserializeCollapsedKeys(value: string[]): Set<string> {
  return new Set(value);
}

function areSetsEqual(left: Set<string>, right: Set<string>): boolean {
  if (left.size !== right.size) {
    return false;
  }
  for (const key of left) {
    if (!right.has(key)) {
      return false;
    }
  }
  return true;
}
