import { router, usePathname, type Href } from "expo-router";
import { useCallback } from "react";
import { hostIdFromPathname } from "@/plugins/routes";
import {
  navigateToWorkspace,
  useActiveWorkspaceSelection,
  type ActiveWorkspaceSelection,
} from "@/stores/navigation-active-workspace-store";
import { buildNewWorkspaceRoute } from "@/utils/host-routes";

/** Open a fresh chat in the current workspace, or ask for a project first. */
export function openSidebarNewChat(
  selection: ActiveWorkspaceSelection | null,
  currentHostId: string | null,
): void {
  if (selection) {
    navigateToWorkspace({
      ...selection,
      target: { kind: "draft", draftId: "new" },
    });
    return;
  }
  router.push(buildNewWorkspaceRoute(currentHostId ? { serverId: currentHostId } : {}) as Href);
}

export function useSidebarNewChat(onBeforeNavigate?: () => void): () => void {
  const selection = useActiveWorkspaceSelection();
  const pathname = usePathname();
  const currentHostId = hostIdFromPathname(pathname);
  return useCallback(() => {
    onBeforeNavigate?.();
    openSidebarNewChat(selection, currentHostId);
  }, [currentHostId, onBeforeNavigate, selection]);
}
