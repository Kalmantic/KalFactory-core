import { useEffect, useSyncExternalStore } from "react";
import { resolveWorkspaceTabFeatureScreen } from "@/desktop/analytics/feature-catalog";
import {
  captureFeatureScreen,
  getFactoryFloorStage,
  subscribeFactoryFloorStage,
} from "@/desktop/analytics/track-feature";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";

export function useWorkspaceTabFeatureAnalytics(
  tab: { descriptor: { target: WorkspaceTabTarget } } | null | undefined,
): void {
  const target = tab?.descriptor.target ?? null;
  const floorStage = useSyncExternalStore(
    subscribeFactoryFloorStage,
    getFactoryFloorStage,
    getFactoryFloorStage,
  );
  const pluginPanelId = target?.kind === "plugin" ? target.panelId : undefined;
  const screen = target
    ? resolveWorkspaceTabFeatureScreen({
        tabKind: target.kind,
        pluginPanelId,
        floorStage,
      })
    : null;

  useEffect(() => {
    if (screen) {
      captureFeatureScreen(screen);
    }
  }, [screen]);
}
