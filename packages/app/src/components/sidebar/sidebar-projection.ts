import { buildStatusGroups } from "@/hooks/sidebar-status-view-model";
import {
  splitPinnedSidebarGroups,
  type PinnedSidebarGroups,
  type PinnedSidebarKeys,
} from "@/hooks/use-sidebar-pins";
import type {
  SidebarProjectEntry,
  SidebarWorkspaceEntry,
} from "@/hooks/use-sidebar-workspaces-list";
import type { SidebarGroupMode } from "@/stores/sidebar-view-store";
import {
  resolveSidebarProjectIconTargets,
  type SidebarProjectIconTarget,
} from "@/utils/sidebar-project-row-model";
import {
  buildSidebarShortcutSections,
  type SidebarShortcutModel,
  type SidebarShortcutSection,
} from "@/utils/sidebar-shortcuts";
import {
  applyOccupyingFactoriesToSidebar,
  flattenFactoryOccupancyGroups,
  groupFactoryOccupancyProjects,
  type FactoryOccupancyProjectGroups,
  type OccupyingFactoryRef,
} from "@/utils/factory-occupancy";
import { presentFactorySidebarProjects } from "@/utils/factory-sidebar";
import { statusWorkspaceGroups, type SidebarWorkspaceGroup } from "./sidebar-labels";

export interface SidebarProjection {
  projects: SidebarProjectEntry[];
  workspaceEntriesByKey: Map<string, SidebarWorkspaceEntry>;
  projectNamesByViewKey: Map<string, string>;
  pinnedGroups: PinnedSidebarGroups;
  factoryOccupancyGroups: FactoryOccupancyProjectGroups;
  workspaceGroups: SidebarWorkspaceGroup[];
  /**
   * The project icons this projection needs fetched, keyed by `projectViewKey` — one per project,
   * whatever the mode groups by. It sits here rather than beside `useProjectIcons` in the list
   * because it is the same `projects` the rows above are projected from: a mode that renders a
   * row can only ever ask for an icon this list already covers. It used to be derived in the
   * list, under a `groupMode === "status"` gate written when status was the only mode that put
   * icons on rows.
   */
  projectIconTargets: SidebarProjectIconTarget[];
  shortcutModel: SidebarShortcutModel;
}

export interface SidebarProjectionInput {
  projects: SidebarProjectEntry[];
  searchQuery?: string;
  pinnedKeys: PinnedSidebarKeys;
  pinnedWorkspaceOrder: string[];
  workspaceEntriesByKey: ReadonlyMap<string, SidebarWorkspaceEntry>;
  projectNamesByViewKey: Map<string, string>;
  groupMode: SidebarGroupMode;
  pinnedCollapsed: boolean;
  collapsedProjectKeys: Pick<ReadonlySet<string>, "has">;
  collapsedWorkspaceGroupKeys: ReadonlySet<string>;
  selectedWorkspaceKey?: string | null;
  factoryAgentWorkspaceIds?: ReadonlySet<string>;
  occupyingFactories?: readonly OccupyingFactoryRef[];
  productName?: string;
}

export function buildSidebarProjection(input: SidebarProjectionInput): SidebarProjection {
  const factorySidebar = presentFactorySidebarProjects({
    projects: input.projects,
    workspaceEntriesByKey: input.workspaceEntriesByKey,
    projectNamesByViewKey: input.projectNamesByViewKey,
    selectedWorkspaceKey: input.selectedWorkspaceKey,
    pinnedWorkspaceKeys: new Set(input.pinnedKeys.pinnedWorkspaceKeys),
    factoryAgentWorkspaceIds: input.factoryAgentWorkspaceIds,
    productName: input.productName,
  });
  const query = input.searchQuery?.trim().toLowerCase() ?? "";
  // Search the displayed Factory name, not the underlying branch/slug. Keep the no-query path
  // untouched so normal row order and entry identity do not change.
  const visibleSidebar = query ? filterPresentedProjects(factorySidebar, query) : factorySidebar;
  const occupyingSidebar = applyOccupyingFactoriesToSidebar({
    projects: visibleSidebar.projects,
    workspaceEntriesByKey: visibleSidebar.workspaceEntriesByKey,
    occupying: input.occupyingFactories ?? [],
  });
  const presentedInput = {
    ...input,
    projects: occupyingSidebar.projects,
    workspaceEntriesByKey: occupyingSidebar.workspaceEntriesByKey,
    projectNamesByViewKey: visibleSidebar.projectNamesByViewKey,
  };
  const pinnedSplit = splitPinnedSidebarGroups({
    projects: presentedInput.projects,
    keys: input.pinnedKeys,
    pinnedWorkspaceOrder: input.pinnedWorkspaceOrder,
  });
  const factoryOccupancyGroups = groupFactoryOccupancyProjects(
    pinnedSplit.unpinnedProjects,
    input.occupyingFactories ?? [],
  );
  const pinnedGroups = {
    ...pinnedSplit,
    unpinnedProjects: flattenFactoryOccupancyGroups(factoryOccupancyGroups),
  };
  const pinnedWorkspaceKeys = new Set(input.pinnedKeys.pinnedWorkspaceKeys);
  const unpinnedWorkspaces = Array.from(presentedInput.workspaceEntriesByKey.values()).filter(
    (workspace) => !pinnedWorkspaceKeys.has(workspace.workspaceKey),
  );
  // One switch decides both what the list groups by and what the keyboard shortcuts walk, so the
  // two cannot disagree and a new grouping mode is a compile error here rather than a silent
  // fall-through to the project rows.
  const workspaceGroups = buildWorkspaceGroups(presentedInput, unpinnedWorkspaces);

  const sections: SidebarShortcutSection[] = [];
  if (!input.pinnedCollapsed) {
    sections.push({ workspaces: pinnedGroups.pinnedChats });
  }
  if (input.groupMode === "project") {
    sections.push(
      ...pinnedGroups.unpinnedProjects.map((project) => ({
        workspaces: project.workspaces,
        collapsed: input.collapsedProjectKeys.has(project.viewKey),
      })),
    );
  } else {
    sections.push(
      ...workspaceGroups.map((group) => ({
        workspaces: group.rows,
        collapsed: input.collapsedWorkspaceGroupKeys.has(group.key),
      })),
    );
  }

  return {
    projects: occupyingSidebar.projects,
    workspaceEntriesByKey: occupyingSidebar.workspaceEntriesByKey,
    projectNamesByViewKey: visibleSidebar.projectNamesByViewKey,
    pinnedGroups,
    factoryOccupancyGroups,
    workspaceGroups,
    projectIconTargets: resolveSidebarProjectIconTargets(presentedInput.projects),
    shortcutModel: buildSidebarShortcutSections({ sections }),
  };
}

function filterPresentedProjects(
  sidebar: ReturnType<typeof presentFactorySidebarProjects>,
  query: string,
): ReturnType<typeof presentFactorySidebarProjects> {
  const projects = sidebar.projects.filter((project) =>
    project.projectName.toLowerCase().includes(query),
  );
  const projectKeys = new Set(projects.map((project) => project.viewKey));
  const workspaceKeys = new Set(
    projects.flatMap((project) => project.workspaces.map((workspace) => workspace.workspaceKey)),
  );
  return {
    projects,
    workspaceEntriesByKey: new Map(
      [...sidebar.workspaceEntriesByKey].filter(([key]) => workspaceKeys.has(key)),
    ),
    projectNamesByViewKey: new Map(
      [...sidebar.projectNamesByViewKey].filter(([key]) => projectKeys.has(key)),
    ),
  };
}

/** Project mode keeps its project headers and groups nothing; status mode groups the rows. */
function buildWorkspaceGroups(
  input: SidebarProjectionInput,
  unpinnedWorkspaces: SidebarWorkspaceEntry[],
): SidebarWorkspaceGroup[] {
  switch (input.groupMode) {
    case "project":
      return [];
    case "status":
      return statusWorkspaceGroups(
        buildStatusGroups(unpinnedWorkspaces, input.projectNamesByViewKey),
      );
  }
}
