import { router, usePathname } from "expo-router";
import { Factory, GitPullRequest, Plus } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { MenuTriggerState } from "@/components/ui/menu";
import { useIsCompactFormFactor } from "@/constants/layout";
import { resolvePluginIcon } from "@/plugins/icons";
import { useInstalledPlugins } from "@/plugins/registry";
import { buildPluginSurfaceRoute, hostIdFromPathname } from "@/plugins/routes";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";
import {
  groupPluginSidebarContributions,
  rememberPluginContributionHost,
  selectPluginSidebarTarget,
  CREATE_RAIL_MENU_SIDE,
  createRailOpensOnHover,
  type PluginSidebarGroup,
} from "@/plugins/sidebar-groups";
import { useFactoryHostId, useOpenRunModeChat } from "@/plugins/run-mode/use-run-mode-chat";
import { ICON_SIZE, type Theme } from "@/styles/theme";

const ThemedPlus = withUnistyles(Plus);
const ThemedFactory = withUnistyles(Factory);
const ThemedGitPullRequest = withUnistyles(GitPullRequest);
const foregroundColorMapping = (theme: Theme) => ({ color: theme.colors.foreground });
const foregroundMutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

function PluginCreateMenuItem({
  group,
  currentHostId,
  eligibleServerIds,
  onBeforeNavigate,
}: {
  group: PluginSidebarGroup;
  currentHostId: string | null;
  eligibleServerIds?: ReadonlySet<string>;
  onBeforeNavigate?: () => void;
}) {
  const Icon = resolvePluginIcon(group.icon);
  const ThemedIcon = useMemo(() => withUnistyles(Icon), [Icon]);
  const leading = useMemo(
    () => <ThemedIcon size={ICON_SIZE.sm} uniProps={foregroundMutedColorMapping} />,
    [ThemedIcon],
  );
  const target = selectPluginSidebarTarget(group, currentHostId, eligibleServerIds);
  const route = target
    ? buildPluginSurfaceRoute(target.plugin.serverId, group.pluginId, {
        kind: "sidebar",
        id: group.contributionId,
      })
    : null;
  const onSelect = useCallback(() => {
    if (!target || !route) return;
    rememberPluginContributionHost(group.key, target.plugin.serverId);
    onBeforeNavigate?.();
    router.push(route);
  }, [group.key, onBeforeNavigate, route, target]);
  if (!target || !route) return null;
  const title = target.item.title;
  return (
    <DropdownMenuItem
      testID={`plugin-sidebar-${group.pluginId}-${group.contributionId}`}
      leading={leading}
      onSelect={onSelect}
    >
      {title}
    </DropdownMenuItem>
  );
}

export function SidebarNewMenu({
  onBeforeNavigate,
  iconOnly = false,
  active = true,
}: {
  onBeforeNavigate?: () => void;
  iconOnly?: boolean;
  active?: boolean;
}) {
  const { t } = useTranslation();
  const plugins = useInstalledPlugins();
  const hostFilters = useSidebarViewStore((state) => state.hostFilters);
  const pathname = usePathname();
  const isCompact = useIsCompactFormFactor();
  const [open, setOpen] = useState(false);
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const groups = useMemo(() => groupPluginSidebarContributions(plugins), [plugins]);
  // Factory work starts in the chat: these open the start chat in a run mode.
  const factoryHostId = useFactoryHostId();
  const openRunModeChat = useOpenRunModeChat(onBeforeNavigate);
  const factoryLeading = useMemo(
    () => <ThemedFactory size={ICON_SIZE.sm} uniProps={foregroundMutedColorMapping} />,
    [],
  );
  const pullRequestLeading = useMemo(
    () => <ThemedGitPullRequest size={ICON_SIZE.sm} uniProps={foregroundMutedColorMapping} />,
    [],
  );
  const openFactoryChat = useCallback(() => openRunModeChat("factory"), [openRunModeChat]);
  const openPullRequestChat = useCallback(() => openRunModeChat("pr"), [openRunModeChat]);
  const currentHostId = hostIdFromPathname(pathname);
  const eligibleServerIds = useMemo(
    () => (hostFilters.length > 0 ? new Set(hostFilters) : undefined),
    [hostFilters],
  );
  const eligibleGroups = groups.filter(
    (group) => selectPluginSidebarTarget(group, currentHostId, eligibleServerIds) !== null,
  );
  const createLabel = t("sidebar.actions.create");

  useEffect(() => {
    if (!active) {
      setOpen(false);
    }
  }, [active]);

  const handlePointerEnter = useCallback(() => {
    if (active && !iconOnly && createRailOpensOnHover(isCompact)) {
      setOpen(true);
    }
  }, [active, iconOnly, isCompact]);

  const handleOpenChange = useCallback((nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) setTooltipOpen(false);
  }, []);

  const triggerStyle = useCallback(
    ({ hovered, open: menuOpen }: MenuTriggerState) => [
      iconOnly ? styles.miniButton : styles.button,
      (hovered || menuOpen) && styles.buttonHovered,
    ],
    [iconOnly],
  );

  if (eligibleGroups.length === 0 && !factoryHostId) return null;

  return (
    <DropdownMenu open={active && open} onOpenChange={handleOpenChange} compactMode="sheet">
      <View
        style={iconOnly ? styles.miniContainer : styles.container}
        onPointerEnter={handlePointerEnter}
      >
        {iconOnly ? (
          <Tooltip
            open={tooltipOpen && !open}
            onOpenChange={setTooltipOpen}
            enabledOnDesktop={active}
            delayDuration={300}
          >
            <TooltipTrigger asChild>
              <DropdownMenuTrigger
                testID="mini-sidebar-new"
                accessibilityRole="button"
                accessibilityLabel={createLabel}
                style={triggerStyle}
              >
                {({ hovered, open: menuOpen }) => (
                  <ThemedPlus
                    size={ICON_SIZE.md}
                    uniProps={
                      hovered || menuOpen ? foregroundColorMapping : foregroundMutedColorMapping
                    }
                  />
                )}
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent side="right" align="center" offset={8}>
              <Text style={styles.tooltipLabel}>{createLabel}</Text>
            </TooltipContent>
          </Tooltip>
        ) : (
          <DropdownMenuTrigger
            testID="sidebar-new"
            accessibilityRole="button"
            accessibilityLabel={createLabel}
            style={triggerStyle}
          >
            {({ hovered, open: menuOpen }) => {
              const highlighted = hovered || menuOpen;
              return (
                <>
                  <ThemedPlus
                    size={ICON_SIZE.sm}
                    uniProps={highlighted ? foregroundColorMapping : foregroundMutedColorMapping}
                  />
                  <Text style={[styles.label, highlighted && styles.labelHighlighted]}>
                    {createLabel}
                  </Text>
                </>
              );
            }}
          </DropdownMenuTrigger>
        )}
      </View>
      <DropdownMenuContent
        side={CREATE_RAIL_MENU_SIDE}
        align="start"
        offset={8}
        width={240}
        sheetTitle={createLabel}
        testID="sidebar-new-menu"
      >
        {factoryHostId ? (
          <>
            <DropdownMenuItem
              testID="sidebar-new-factory"
              leading={factoryLeading}
              onSelect={openFactoryChat}
            >
              {t("openProject.tiles.factory.title")}
            </DropdownMenuItem>
            <DropdownMenuItem
              testID="sidebar-new-pr"
              leading={pullRequestLeading}
              onSelect={openPullRequestChat}
            >
              {t("openProject.tiles.pr.title")}
            </DropdownMenuItem>
          </>
        ) : null}
        {eligibleGroups.map((group) => (
          <PluginCreateMenuItem
            key={group.key}
            group={group}
            currentHostId={currentHostId}
            eligibleServerIds={eligibleServerIds}
            onBeforeNavigate={onBeforeNavigate}
          />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    paddingHorizontal: theme.spacing[2],
    justifyContent: "center",
    userSelect: "none",
  },
  miniContainer: {
    width: 40,
    alignItems: "center",
    justifyContent: "center",
    userSelect: "none",
  },
  button: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minHeight: 32,
    paddingVertical: theme.spacing[1.5],
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.lg,
  },
  miniButton: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.borderRadius.md,
  },
  buttonHovered: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  label: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.normal,
    color: theme.colors.foregroundMuted,
  },
  labelHighlighted: {
    color: theme.colors.foreground,
  },
  tooltipLabel: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
}));
