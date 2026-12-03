import type { PluginPickProjectOptions, PluginProjectSelection } from "@openkals/plugin";
import { useCallback, useEffect, useRef } from "react";
import { getIsElectron } from "@/constants/platform";
import { useIsLocalDaemon } from "@/hooks/use-is-local-daemon";
import { useAddProjectFlowStore } from "@/stores/add-project-flow-store";
import {
  useSessionStore,
  type ProjectDescriptor,
  type WorkspaceDescriptor,
} from "@/stores/session-store";
import type { AddProjectStartIntent } from "@/add-project-flow/model";
import { isInternalProjectPath } from "@/add-project-flow/options";

/** Projects have no pin of their own; a pinned child workspace keeps the project visible. */
export function pluginProjectSelections(
  projects: Iterable<
    Pick<ProjectDescriptor, "projectId" | "projectRootPath" | "projectDisplayName" | "projectKind">
  >,
  workspaces: Iterable<Pick<WorkspaceDescriptor, "projectId" | "pinnedAt">>,
): PluginProjectSelection[] {
  const pins = new Map<string, { pinned: boolean; unknown: boolean }>();
  for (const workspace of workspaces) {
    const state = pins.get(workspace.projectId) ?? { pinned: false, unknown: false };
    if (workspace.pinnedAt) state.pinned = true;
    else if (workspace.pinnedAt === undefined) state.unknown = true;
    pins.set(workspace.projectId, state);
  }
  return Array.from(projects)
    .filter((project) => !isInternalProjectPath(project.projectRootPath))
    .toReversed()
    .map((project) => {
      const pin = pins.get(project.projectId);
      const selection: {
        projectId: string;
        rootPath: string;
        displayName: string;
        projectKind: ProjectDescriptor["projectKind"];
        hasPinnedWorkspace?: boolean;
      } = {
        projectId: project.projectId,
        rootPath: project.projectRootPath,
        displayName: project.projectDisplayName,
        projectKind: project.projectKind,
      };
      if (pin?.pinned) selection.hasPinnedWorkspace = true;
      else if (!pin?.unknown) selection.hasPinnedWorkspace = false;
      return selection;
    });
}

/** Project acquisition remains host-owned; plugins receive a descriptor, never router access. */
export function usePluginProjectActions(serverId: string) {
  const isLocal = useIsLocalDaemon(serverId);
  const selectionId = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (selectionId.current !== null) {
        useAddProjectFlowStore.getState().cancel(selectionId.current);
      }
    },
    [serverId],
  );
  const pickProject = useCallback(
    async (options: PluginPickProjectOptions) => {
      let intent: AddProjectStartIntent = "directory-search";
      if (options.method === "github") intent = "github";
      else if (options.method === "new") intent = "new-directory";
      else if (getIsElectron() && isLocal) intent = "browse";
      const pending = useAddProjectFlowStore.getState().select({
        preferredHostId: serverId,
        intent,
        suggestedName: options.suggestedName,
      });
      const id = useAddProjectFlowStore.getState().request?.id ?? null;
      selectionId.current = id;
      const selected = await pending;
      if (selectionId.current === id) selectionId.current = null;
      return selected;
    },
    [isLocal, serverId],
  );
  const listProjects = useCallback(async (): Promise<readonly PluginProjectSelection[]> => {
    const session = useSessionStore.getState().sessions[serverId];
    return pluginProjectSelections(
      session?.projects.values() ?? [],
      session?.workspaces.values() ?? [],
    );
  }, [serverId]);
  return { pickProject, listProjects };
}
