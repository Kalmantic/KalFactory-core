import { usePathname } from "expo-router";
import { useEffect } from "react";
import { resolveRouteFeatureScreen } from "@/desktop/analytics/feature-catalog";
import { captureFeatureScreen } from "@/desktop/analytics/track-feature";
import { useAddProjectFlowStore } from "@/stores/add-project-flow-store";

export function useDesktopFeatureAnalytics(): void {
  const pathname = usePathname();
  const addProjectOpen = useAddProjectFlowStore((state) => state.request !== null);
  const screen = resolveRouteFeatureScreen({ pathname, addProjectOpen });

  useEffect(() => {
    if (screen) {
      captureFeatureScreen(screen);
    }
  }, [screen]);
}
