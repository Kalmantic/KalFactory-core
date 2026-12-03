import { captureDesktopEvent } from "@/desktop/analytics/desktop-analytics";
import { rememberFactoryFloorStage, captureFeatureScreen } from "@/desktop/analytics/track-feature";
import { isFactoryFloorFeatureScreen } from "@/desktop/analytics/feature-catalog";

export function reportPluginHostUsage(event: {
  name: string;
  properties?: Readonly<Record<string, string>>;
}): void {
  const screen = event.properties?.screen;
  if (event.name === "screen.viewed" && screen && isFactoryFloorFeatureScreen(screen)) {
    rememberFactoryFloorStage(screen);
    captureFeatureScreen(screen);
    return;
  }
  void captureDesktopEvent(event);
}
