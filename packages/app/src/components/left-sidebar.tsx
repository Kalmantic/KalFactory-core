import { router } from "expo-router";
import { memo, useCallback, useMemo } from "react";
import { View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet } from "react-native-unistyles";

import { TitlebarDragRegion } from "@/components/desktop/titlebar-drag-region";
import { resolveDesktopSidebarWidth } from "@/components/desktop-sidebar-layout";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useCloseAgentListGesture } from "@/mobile-panels/gestures";
import { MobilePanelOverlay } from "@/mobile-panels/presentation";
import { usePanelStore } from "@/stores/panel-store";
import { FactoryAppsNav } from "@/studio/apps-nav";
import { buildNewWorkspaceRoute, buildSettingsRoute } from "@/utils/host-routes";
import { RetainedPanelActivity } from "@/components/retained-panel";

/** Factory sidebar: running apps and Settings. */
export const LeftSidebar = memo(function LeftSidebar({ active }: { active: boolean }) {
  const insets = useSafeAreaInsets();
  const compact = useIsCompactFormFactor();
  const showMobileAgent = usePanelStore((state) => state.showMobileAgent);
  const { gesture: closeGesture } = useCloseAgentListGesture();
  const sidebarWidth = usePanelStore((state) => state.sidebarWidth);
  const { width: viewportWidth } = useWindowDimensions();
  const width = resolveDesktopSidebarWidth({ requestedWidth: sidebarWidth, viewportWidth });

  const openHome = useCallback(() => {
    if (compact) showMobileAgent();
    router.push(buildNewWorkspaceRoute());
  }, [compact, showMobileAgent]);
  const openSettings = useCallback(() => {
    if (compact) showMobileAgent();
    router.push(buildSettingsRoute());
  }, [compact, showMobileAgent]);

  const desktopStyle = useMemo(
    () => [styles.sidebar, { width, paddingTop: insets.top }],
    [insets.top, width],
  );
  const body = (
    <View style={compact ? styles.compactSidebar : desktopStyle}>
      <TitlebarDragRegion />
      <FactoryAppsNav onHome={openHome} onSettings={openSettings} />
    </View>
  );

  if (compact) {
    return (
      <RetainedPanelActivity active={active}>
        <MobilePanelOverlay
          panel="agent-list"
          panelStyle={styles.compact}
          closeGesture={closeGesture}
        >
          {body}
        </MobilePanelOverlay>
      </RetainedPanelActivity>
    );
  }

  return (
    <RetainedPanelActivity active={active}>
      <View style={active ? styles.shown : styles.hidden}>{body}</View>
    </RetainedPanelActivity>
  );
});

const styles = StyleSheet.create((theme) => ({
  sidebar: {
    height: "100%",
    backgroundColor: theme.colors.surfaceSidebar,
    borderRightWidth: 1,
    borderRightColor: theme.colors.border,
  },
  compact: { flex: 1 },
  compactSidebar: {
    flex: 1,
    height: "100%",
    backgroundColor: theme.colors.surfaceSidebar,
  },
  shown: { height: "100%" },
  hidden: { height: "100%", display: "none" },
}));
