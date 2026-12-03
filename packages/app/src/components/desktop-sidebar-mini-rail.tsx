import { router, usePathname } from "expo-router";
import {
  CalendarClock,
  ChartNoAxesColumn,
  History,
  Home,
  Settings,
  SquarePen,
  type LucideIcon,
} from "lucide-react-native";
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text, View, type PressableStateCallbackType } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { DESKTOP_MINI_SIDEBAR_WIDTH } from "@/components/desktop-sidebar-layout";
import { SidebarNewMenu } from "@/components/sidebar/sidebar-new-menu";
import { useSidebarNewChat } from "@/components/sidebar/sidebar-new-chat";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useInstalledPlugins } from "@/plugins/registry";
import { buildPluginSurfaceRoute, hostIdFromPathname } from "@/plugins/routes";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";
import { HealIcon } from "@/components/icons/heal-icon";
import { useMedicNavigation } from "@/components/sidebar/use-medic-navigation";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import {
  buildNewWorkspaceRoute,
  buildSchedulesRoute,
  buildSessionsRoute,
  buildSettingsRoute,
} from "@/utils/host-routes";

interface RailActionProps {
  icon: LucideIcon | typeof HealIcon;
  label: string;
  onPress: () => void;
  selected?: boolean;
  testID: string;
}

const foregroundIcon = (theme: Theme) => ({ color: theme.colors.foreground });
const mutedIcon = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

function RailAction({ icon: Icon, label, onPress, selected = false, testID }: RailActionProps) {
  const [focused, setFocused] = useState(false);
  const ThemedIcon = useMemo(() => withUnistyles(Icon), [Icon]);
  const accessibilityState = useMemo(() => ({ selected }), [selected]);
  const handleFocus = useCallback(() => setFocused(true), []);
  const handleBlur = useCallback(() => setFocused(false), []);
  const actionStyle = useCallback(
    ({ hovered, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.action,
      (hovered || pressed || selected) && styles.actionHighlighted,
      focused && styles.actionFocused,
    ],
    [focused, selected],
  );
  const renderIcon = useCallback(
    ({ hovered, pressed }: PressableStateCallbackType & { hovered?: boolean }) => (
      <>
        {selected ? <View style={styles.selectedBar} /> : null}
        <ThemedIcon
          size={ICON_SIZE.md}
          uniProps={hovered || pressed || focused || selected ? foregroundIcon : mutedIcon}
        />
      </>
    ),
    [ThemedIcon, focused, selected],
  );
  return (
    <Tooltip delayDuration={300}>
      <TooltipTrigger asChild>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityState={accessibilityState}
          accessible
          nativeID={testID}
          testID={testID}
          onFocus={handleFocus}
          onBlur={handleBlur}
          onPress={onPress}
          style={actionStyle}
        >
          {renderIcon}
        </Pressable>
      </TooltipTrigger>
      <TooltipContent side="right" align="center" offset={8}>
        <Text style={styles.tooltipLabel}>{label}</Text>
      </TooltipContent>
    </Tooltip>
  );
}

/** Persistent desktop navigation while the full project sidebar is unpinned. */
export function DesktopSidebarMiniRail({ topInset = 0 }: { topInset?: number }) {
  const pathname = usePathname();
  const { t } = useTranslation();
  const plugins = useInstalledPlugins();
  const hostFilters = useSidebarViewStore((state) => state.hostFilters);
  const currentHostId = hostIdFromPathname(pathname);
  const openChat = useSidebarNewChat();
  const eligibleServerIds = useMemo(
    () => (hostFilters.length > 0 ? new Set(hostFilters) : undefined),
    [hostFilters],
  );
  const impactCandidates = plugins.filter(
    (plugin) =>
      plugin.id === "software-factory" &&
      plugin.surfaces.some((surface) => surface.id === "impact") &&
      (!eligibleServerIds || eligibleServerIds.has(plugin.serverId)),
  );
  // Match the expanded sidebar: a current-host impact wins; without one, only a
  // single eligible installation can be selected without guessing the host.
  const impactTarget =
    impactCandidates.find((plugin) => plugin.serverId === currentHostId) ??
    (impactCandidates.length === 1 ? impactCandidates[0] : undefined);

  const openImpact = useCallback(() => {
    if (!impactTarget) return;
    router.push(
      buildPluginSurfaceRoute(impactTarget.serverId, impactTarget.id, {
        kind: "surface",
        id: "impact",
      }),
    );
  }, [impactTarget]);
  const openHistory = useCallback(() => router.push(buildSessionsRoute()), []);
  const openSchedules = useCallback(() => router.push(buildSchedulesRoute()), []);
  const openHome = useCallback(() => router.push(buildNewWorkspaceRoute()), []);
  const openSettings = useCallback(() => router.push(buildSettingsRoute()), []);
  const medic = useMedicNavigation();
  const topSpacerStyle = useMemo(() => ({ height: topInset }), [topInset]);

  return (
    <View
      testID="desktop-sidebar-mini-rail"
      accessibilityLabel="Collapsed sidebar"
      style={styles.rail}
    >
      <View style={topSpacerStyle} pointerEvents="none" />
      <View style={styles.group}>
        <SidebarNewMenu iconOnly />
        <RailAction
          icon={SquarePen}
          label={t("sidebar.sections.newChat")}
          onPress={openChat}
          testID="mini-sidebar-new-chat"
        />
        {impactTarget ? (
          <RailAction
            icon={ChartNoAxesColumn}
            label="Your impact"
            onPress={openImpact}
            selected={pathname.includes("/plugin/software-factory/surface/impact")}
            testID="mini-sidebar-impact"
          />
        ) : null}
      </View>
      <View style={styles.flexSpacer} pointerEvents="none" />
      <View style={styles.lowerGroup}>
        <RailAction
          icon={History}
          label={t("sidebar.sections.sessions")}
          onPress={openHistory}
          selected={pathname.includes("/sessions")}
          testID="mini-sidebar-history"
        />
        <RailAction
          icon={CalendarClock}
          label={t("sidebar.sections.schedules")}
          onPress={openSchedules}
          selected={pathname.includes("/schedules")}
          testID="mini-sidebar-schedules"
        />
        {medic.visible ? (
          <RailAction
            icon={HealIcon}
            label={t("sidebar.sections.medic")}
            onPress={medic.open}
            selected={medic.active}
            testID="mini-sidebar-medic"
          />
        ) : null}
      </View>
      <View style={styles.bottomGroup}>
        <RailAction
          icon={Home}
          label={t("sidebar.actions.home")}
          onPress={openHome}
          selected={pathname === "/" || pathname.startsWith("/new")}
          testID="mini-sidebar-home"
        />
        <RailAction
          icon={Settings}
          label={t("sidebar.actions.settings")}
          onPress={openSettings}
          selected={pathname.startsWith("/settings")}
          testID="mini-sidebar-settings"
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  rail: {
    width: DESKTOP_MINI_SIDEBAR_WIDTH,
    flexShrink: 0,
    alignSelf: "stretch",
    backgroundColor: theme.colors.surfaceSidebar,
    borderRightWidth: 1,
    borderRightColor: theme.colors.border,
    paddingTop: theme.spacing[2],
    paddingBottom: theme.spacing[2],
  },
  group: {
    alignItems: "center",
    gap: theme.spacing[1],
  },
  flexSpacer: {
    flex: 1,
  },
  lowerGroup: {
    alignItems: "center",
    gap: theme.spacing[1],
    marginBottom: theme.spacing[3],
  },
  bottomGroup: {
    alignItems: "center",
    gap: theme.spacing[1],
  },
  action: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.borderRadius.md,
  },
  actionHighlighted: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  actionFocused: {
    outlineWidth: 2,
    outlineStyle: "solid",
    outlineColor: theme.colors.foreground,
    outlineOffset: 2,
  },
  selectedBar: {
    position: "absolute",
    left: 0,
    top: 9,
    bottom: 9,
    width: 2,
    backgroundColor: theme.colors.foreground,
  },
  tooltipLabel: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
}));
