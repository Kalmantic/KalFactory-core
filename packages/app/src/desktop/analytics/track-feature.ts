import { captureDesktopEvent } from "@/desktop/analytics/desktop-analytics";
import {
  isFactoryFloorFeatureScreen,
  type DesktopFeatureScreen,
} from "@/desktop/analytics/feature-catalog";

let lastScreen: string | null = null;
let floorStage: string | null = null;
const floorStageListeners = new Set<() => void>();

export function captureFeatureScreen(screen: DesktopFeatureScreen): void {
  if (lastScreen === screen) {
    return;
  }
  lastScreen = screen;
  void captureDesktopEvent({ name: "screen.viewed", properties: { screen } });
}

export function rememberFactoryFloorStage(screen: string): void {
  if (!isFactoryFloorFeatureScreen(screen) || floorStage === screen) {
    return;
  }
  floorStage = screen;
  for (const listener of floorStageListeners) {
    listener();
  }
}

export function getFactoryFloorStage(): string | null {
  return floorStage;
}

export function subscribeFactoryFloorStage(listener: () => void): () => void {
  floorStageListeners.add(listener);
  return () => {
    floorStageListeners.delete(listener);
  };
}

export function resetDesktopFeatureTrackingForTests(): void {
  lastScreen = null;
  floorStage = null;
}
