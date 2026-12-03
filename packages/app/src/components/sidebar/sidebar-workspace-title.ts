import { useMemo } from "react";
import { useStoreWithEqualityFn } from "zustand/traditional";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import type { WorkspaceTitleSource } from "@/hooks/use-settings";
import { STATUS_BUCKET_LABELS } from "@/hooks/sidebar-status-view-model";
import { useSessionStore } from "@/stores/session-store";
import { isFactoryWorkspacePath } from "@/utils/factory-owned-agent";
import { resolveFactoryWorkspaceLabel, type FactoryNameFields } from "@/utils/factory-sidebar";
import { collectAllTabs, useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";

type SidebarWorkspaceLabelFields = Pick<SidebarWorkspaceEntry, "name" | "currentBranch"> & {
  title?: string | null;
  workspaceDirectory?: string | null;
  projectName?: string;
  prHint?: { number: number } | null;
};

export function resolveSidebarWorkspacePrimaryLabel(input: {
  workspace: SidebarWorkspaceLabelFields;
  workspaceTitleSource: WorkspaceTitleSource;
  siblingWorkspaces?: readonly FactoryNameFields[];
  nestedUnderProject?: boolean;
  surface?: "factory" | "pr" | null;
  productName?: string;
}): string {
  if (input.nestedUnderProject && input.surface === "factory") return nestedFactoryLabel(input);
  if (input.nestedUnderProject && input.surface === "pr")
    return input.workspace.prHint ? `PR #${input.workspace.prHint.number}` : "PR work";
  if (isFactoryWorkspacePath(input.workspace.workspaceDirectory)) {
    if (input.nestedUnderProject) return nestedFactoryLabel(input);
    return resolveFactoryWorkspaceLabel(
      input.workspace,
      input.siblingWorkspaces ?? [],
      input.productName,
    );
  }
  const label =
    input.workspaceTitleSource === "branch"
      ? (input.workspace.currentBranch ?? input.workspace.name)
      : input.workspace.name;
  if (input.nestedUnderProject && label === input.workspace.projectName) {
    if (input.workspace.prHint) return `PR #${input.workspace.prHint.number}`;
    return input.workspace.currentBranch
      ? `Workspace · ${input.workspace.currentBranch}`
      : "Workspace";
  }
  return label;
}

function nestedFactoryLabel(input: {
  workspace: SidebarWorkspaceLabelFields;
  siblingWorkspaces?: readonly FactoryNameFields[];
  productName?: string;
}): string {
  const name = resolveFactoryWorkspaceLabel(
    input.workspace,
    input.siblingWorkspaces ?? [],
    input.productName,
  );
  return input.workspace.projectName && name !== input.workspace.projectName
    ? `Squad · ${name}`
    : "Agent Squad";
}

export function resolveSidebarWorkspaceAccessibilityLabel(input: {
  workspace: SidebarWorkspaceLabelFields & Pick<SidebarWorkspaceEntry, "statusBucket">;
  workspaceTitleSource: WorkspaceTitleSource;
  siblingWorkspaces?: readonly FactoryNameFields[];
  nestedUnderProject?: boolean;
  surface?: "factory" | "pr" | null;
  productName?: string;
  leadingProjectName?: string | null;
  hostBadgeLabel?: string | null;
  pullRequestLabel?: string | null;
  serviceLabel?: string | null;
}): string {
  const primary = resolveSidebarWorkspacePrimaryLabel(input);
  return [
    input.leadingProjectName,
    primary,
    input.hostBadgeLabel,
    primary === `PR #${input.workspace.prHint?.number}` ? null : input.pullRequestLabel,
    input.serviceLabel,
    input.workspace.statusBucket === "done"
      ? null
      : STATUS_BUCKET_LABELS[input.workspace.statusBucket],
  ]
    .filter((label): label is string => Boolean(label))
    .join(", ");
}

const EMPTY_SIBLINGS: FactoryNameFields[] = [];

// An explicit saved panel also identifies Factories in user-chosen folders. Never infer this
// from a project name or from a station's temporary worktree directory.
export function sidebarWorkspaceSurface(
  targets: readonly WorkspaceTabTarget[],
): "factory" | "pr" | null {
  if (
    targets.some(
      (target) =>
        target.kind === "plugin" &&
        target.pluginId === "software-factory" &&
        target.context === "workspace" &&
        target.panelId === "factory-floor",
    )
  )
    return "factory";
  if (
    targets.some(
      (target) =>
        target.kind === "plugin" &&
        target.pluginId === "software-factory" &&
        target.context === "workspace" &&
        target.panelId === "factory-pr",
    )
  )
    return "pr";
  return null;
}

export function useSidebarWorkspaceSurface(workspaceKey: string): "factory" | "pr" | null {
  return useWorkspaceLayoutStore((state) => {
    const layout = state.layoutByWorkspace[workspaceKey];
    return layout
      ? sidebarWorkspaceSurface(collectAllTabs(layout.root).map((tab) => tab.target))
      : null;
  });
}

export function useFactoryWorkspaceSiblings(serverId: string): readonly FactoryNameFields[] {
  const workspaces = useStoreWithEqualityFn(
    useSessionStore,
    (state) => state.sessions[serverId]?.workspaces,
    Object.is,
  );
  return useMemo(() => (workspaces ? [...workspaces.values()] : EMPTY_SIBLINGS), [workspaces]);
}
