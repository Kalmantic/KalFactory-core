import { router, usePathname } from "expo-router";
import { Home, Settings, type LucideIcon } from "lucide-react-native";
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text, View, type PressableStateCallbackType } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { DESKTOP_MINI_SIDEBAR_WIDTH } from "@/components/desktop-sidebar-layout";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { HealIcon } from "@/components/icons/heal-icon";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import { buildNewWorkspaceRoute, buildSettingsRoute } from "@/utils/host-routes";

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
  const openHome = useCallback(() => router.push(buildNewWorkspaceRoute()), []);
  const openSettings = useCallback(() => router.push(buildSettingsRoute()), []);
  const topSpacerStyle = useMemo(() => ({ height: topInset }), [topInset]);

  return (
    <View
      testID="desktop-sidebar-mini-rail"
      accessibilityLabel="Collapsed sidebar"
      style={styles.rail}
    >
      <View style={topSpacerStyle} pointerEvents="none" />
      <View style={styles.group}>
        <RailAction
          icon={Home}
          label={t("studio.apps")}
          onPress={openHome}
          selected={pathname === "/" || pathname.startsWith("/new")}
          testID="mini-sidebar-apps"
        />
        <Text style={styles.railLabel}>{t("studio.apps")}</Text>
      </View>
      <View style={styles.flexSpacer} pointerEvents="none" />
      <View style={styles.bottomGroup}>
        <RailAction
          icon={Settings}
          label={t("studio.settings")}
          onPress={openSettings}
          selected={pathname.startsWith("/settings")}
          testID="mini-sidebar-settings"
        />
        <Text style={styles.railLabel}>{t("studio.settings")}</Text>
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
  railLabel: {
    color: theme.colors.foreground,
    fontSize: 15,
    textAlign: "center",
  },
}));
