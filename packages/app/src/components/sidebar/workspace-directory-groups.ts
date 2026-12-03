export interface WorkspaceUsageFacts {
  runningAgents: number | null;
  openTabs: number | null;
  activeServices: number | null;
  unfinishedFactory: boolean | null;
}

export type WorkspaceDirectorySection<T> =
  | { kind: "single"; workspace: T }
  | { kind: "group"; key: string; directory: string; workspaces: T[] };

export function normalizeWorkspaceDirectory(directory: string): string {
  const trimmed = directory.trim().replace(/\/+$/, "");
  return trimmed.length > 0 ? trimmed : directory.trim();
}

export function groupWorkspacesByDirectory<T extends { workspaceId: string }>(
  workspaces: readonly T[],
  directoryOf: (workspace: T) => string,
): WorkspaceDirectorySection<T>[] {
  const located = workspaces.map((workspace) => ({
    workspace,
    directory: normalizeWorkspaceDirectory(directoryOf(workspace)),
  }));
  const counts = new Map<string, number>();
  for (const item of located) {
    counts.set(item.directory, (counts.get(item.directory) ?? 0) + 1);
  }
  const emitted = new Set<string>();
  const sections: WorkspaceDirectorySection<T>[] = [];
  for (const item of located) {
    const count = counts.get(item.directory) ?? 0;
    if (count < 2) {
      sections.push({ kind: "single", workspace: item.workspace });
      continue;
    }
    if (emitted.has(item.directory)) continue;
    emitted.add(item.directory);
    const members = located
      .filter((entry) => entry.directory === item.directory)
      .map((entry) => entry.workspace);
    sections.push({
      kind: "group",
      key: item.directory,
      directory: item.directory,
      workspaces: members,
    });
  }
  return sections;
}

export function flattenDirectorySections<T>(
  sections: readonly WorkspaceDirectorySection<T>[],
): T[] {
  return sections.flatMap((section) =>
    section.kind === "single" ? [section.workspace] : section.workspaces,
  );
}

export function sectionWorkspaceIds<T extends { workspaceId: string }>(
  sections: readonly WorkspaceDirectorySection<T>[],
): string[] {
  return sections.flatMap((section) =>
    section.kind === "single"
      ? [section.workspace.workspaceId]
      : section.workspaces.map((workspace) => workspace.workspaceId),
  );
}

export function reorderDirectorySection<T extends { workspaceId: string }>(
  sections: readonly WorkspaceDirectorySection<T>[],
  key: string,
  next: readonly T[],
): T[] {
  return sections.flatMap((section) => {
    if (section.kind === "group" && section.key === key) return [...next];
    if (section.kind === "group") return section.workspaces;
    return [section.workspace];
  });
}

interface TabTreeNode {
  kind: "pane" | "group";
  pane?: { tabIds: readonly string[] };
  group?: { children: readonly TabTreeNode[] };
}

/** Null when the workspace has no saved layout. A saved layout with no tabs is zero. */
export function countTreeTabs(node: TabTreeNode | null | undefined): number | null {
  if (!node) return null;
  const ids = new Set<string>();
  const visit = (current: TabTreeNode): void => {
    if (current.kind === "pane") {
      for (const tabId of current.pane?.tabIds ?? []) ids.add(tabId);
      return;
    }
    for (const child of current.group?.children ?? []) visit(child);
  };
  visit(node);
  return ids.size;
}

/** A missing count is unknown. Unknown is not unused. */
export function workspacePossiblyUnused(facts: WorkspaceUsageFacts): boolean {
  if (facts.runningAgents === null || facts.runningAgents > 0) return false;
  if (facts.openTabs === null || facts.openTabs > 0) return false;
  if (facts.activeServices === null || facts.activeServices > 0) return false;
  if (facts.unfinishedFactory === null || facts.unfinishedFactory) return false;
  return true;
}

export function canSelectForCleanup(input: {
  active: boolean;
  facts: WorkspaceUsageFacts;
}): boolean {
  return !input.active && workspacePossiblyUnused(input.facts);
}
