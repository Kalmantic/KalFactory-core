import React, { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { useFocusEffect } from "@react-navigation/native";
import { useTranslation } from "react-i18next";
import {
  Pressable,
  ScrollView,
  Text,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type PressableStateCallbackType,
  type StyleProp,
  type TextInputKeyPressEventData,
  type ViewStyle,
} from "react-native";
import { ArrowLeft, Plus, Server } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "@/components/ui/button";
import { SearchField } from "@/components/ui/search-field";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { SidebarHeaderRow } from "@/components/sidebar/sidebar-header-row";
import { SidebarSeparator } from "@/components/sidebar/sidebar-separator";
import { TitlebarDragRegion } from "@/components/desktop/titlebar-drag-region";
import { useHosts } from "@/runtime/host-runtime";
import { useLocalDaemonServerId } from "@/hooks/use-is-local-daemon";
import { useEnableBuiltInDaemonOption } from "@/desktop/hooks/use-enable-built-in-daemon-option";
import type { EnableBuiltInDaemonOption } from "@/desktop/hooks/use-enable-built-in-daemon-option";
import { getIsElectron, isWeb } from "@/constants/platform";
import { SETTINGS_DESKTOP_SIDEBAR_WIDTH } from "@/constants/layout";
import { WindowChromeSafeArea } from "@/utils/desktop-window";
import type { Theme } from "@/styles/theme";
import type { HostProfile } from "@/types/host-connection";
import { orderHostsLocalFirst } from "@/types/host-connection";
import type { SettingsView } from "@/navigation/settings-navigation";
import type { HostSectionSlug, SettingsSectionSlug } from "@/utils/host-routes";
import {
  APP_NAV_GROUPS,
  HOST_NAV_GROUPS,
  getVisibleAppNavItems,
  getVisibleHostNavItems,
  groupNavItems,
  type AppNavGroup,
  type AppNavItem,
  type HostNavGroup,
  type HostNavItem,
  type SettingsNavRuntime,
} from "./nav-items";
import {
  filterNavItems,
  type FilteredNavItems,
  type LocalizedNavGroup,
  type LocalizedNavItem,
} from "./nav-filter";
import { HostScopePicker } from "./host-scope-picker";
import { SettingsNavItemButton, type SettingsNavDisplayItem } from "./nav-item-button";

const ThemedPlus = withUnistyles(Plus);
const ThemedServer = withUnistyles(Server);
const priorityAppItemIds = new Set<SettingsSectionSlug>(["account", "integrations"]);

const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

interface LocalizedScope<
  Item extends SettingsNavDisplayItem,
  Group extends AppNavGroup | HostNavGroup,
> {
  itemsById: ReadonlyMap<string, Item>;
  labelsById: ReadonlyMap<string, string>;
  groups: readonly LocalizedNavGroup[];
  filtered: FilteredNavItems;
  declaredGroups: readonly Group[];
}

function localizeScope<
  Item extends SettingsNavDisplayItem,
  Group extends AppNavGroup | HostNavGroup,
>(
  items: readonly Item[],
  groups: readonly Group[],
  translate: (key: string) => string,
  query: string,
  locale?: string,
): LocalizedScope<Item, Group> {
  const groupLabels = new Map(groups.map((group) => [group.id, translate(group.labelKey)]));
  const localizedItems: LocalizedNavItem[] = items.map((item) => ({
    id: item.id,
    label: translate(item.labelKey),
    keywords: item.keywords.map(translate),
    group: item.group,
    groupLabel: item.group ? groupLabels.get(item.group) : undefined,
  }));
  const localizedGroups = groups.map((group) => ({
    id: group.id,
    label: groupLabels.get(group.id) ?? group.id,
  }));

  return {
    itemsById: new Map(items.map((item) => [item.id, item])),
    labelsById: new Map(localizedItems.map((item) => [item.id, item.label])),
    groups: localizedGroups,
    filtered: filterNavItems({ items: localizedItems, groups: localizedGroups, query, locale }),
    declaredGroups: groups,
  };
}

function runtimeForNav(): SettingsNavRuntime {
  if (getIsElectron()) return "electron";
  return isWeb ? "web" : "native";
}

function useSortedHosts(hosts: HostProfile[], localServerId: string | null): HostProfile[] {
  return useMemo(() => orderHostsLocalFirst(hosts, localServerId), [hosts, localServerId]);
}

type HighlightedResult =
  | { readonly scope: "app"; readonly item: AppNavItem }
  | { readonly scope: "host"; readonly item: HostNavItem };

function getHighlightedLabel(
  result: HighlightedResult | null,
  appLabels: ReadonlyMap<string, string>,
  hostLabels: ReadonlyMap<string, string>,
): string | undefined {
  if (result?.scope === "app") return appLabels.get(result.item.id);
  if (result?.scope === "host") return hostLabels.get(result.item.id);
  return undefined;
}

function getSelectedHostSection(view: SettingsView): HostSectionSlug | null {
  if (view.kind === "host") return view.section;
  if (view.kind === "project") return "projects";
  return null;
}

interface SettingsNavProps {
  view: SettingsView;
  onSelectSection: (section: SettingsSectionSlug) => void;
  onSelectHostSection: (section: HostSectionSlug) => void;
  onSelectHost: (serverId: string) => void;
  onAddHost: () => void;
  onBackToWorkspace: () => void;
  activeHostServerId: string | null;
  layout: "desktop" | "mobile";
}

interface GroupedNavigationItemsProps<
  Item extends SettingsNavDisplayItem,
  Group extends AppNavGroup | HostNavGroup,
> {
  activeQuery: boolean;
  groupsFirst?: boolean;
  groups: readonly Group[];
  items: readonly Item[];
  renderItem: (item: Item) => ReactElement;
  translate: (key: string) => string;
}

function GroupedNavigationItems<
  Item extends SettingsNavDisplayItem,
  Group extends AppNavGroup | HostNavGroup,
>({
  activeQuery,
  groupsFirst = false,
  groups,
  items,
  renderItem,
  translate,
}: GroupedNavigationItemsProps<Item, Group>): ReactElement {
  if (activeQuery) return <>{items.map(renderItem)}</>;
  const grouped = groupNavItems(items, groups);
  const groupedBlocks = grouped.groups.map(({ group, items: groupedItems }) => (
    <View key={group.id} style={styles.groupBlock}>
      <Text accessibilityRole="header" style={styles.subgroupLabel}>
        {translate(group.labelKey)}
      </Text>
      {groupedItems.map(renderItem)}
    </View>
  ));

  return (
    <>
      {groupsFirst ? groupedBlocks : grouped.ungrouped.map(renderItem)}
      {groupsFirst ? grouped.ungrouped.map(renderItem) : groupedBlocks}
    </>
  );
}

interface SettingsNavContentProps {
  activeHostServerId: string | null;
  activeQuery: boolean;
  appResultItems: readonly AppNavItem[];
  bottomInsetStyle: StyleProp<ViewStyle>;
  compact: boolean;
  enableBuiltInDaemonOption: EnableBuiltInDaemonOption;
  hasHosts: boolean;
  hostResultItems: readonly HostNavItem[];
  onAddHost: () => void;
  onAppScopeLayout: (event: LayoutChangeEvent) => void;
  onHostListLayout: (event: LayoutChangeEvent) => void;
  onHostScopeLayout: (event: LayoutChangeEvent) => void;
  onSelectHost: (serverId: string) => void;
  preferenceAppResultItems: readonly AppNavItem[];
  priorityAppResultItems: readonly AppNavItem[];
  recoveryItemStyle: (
    state: PressableStateCallbackType & { hovered?: boolean },
  ) => StyleProp<ViewStyle>;
  remainingHostResultItems: readonly HostNavItem[];
  renderAppItem: (item: AppNavItem) => ReactElement;
  renderHostItem: (item: HostNavItem) => ReactElement;
  setupHostResultItems: readonly HostNavItem[];
  sortedHosts: HostProfile[];
  supportAppResultItems: readonly AppNavItem[];
  translate: (key: string) => string;
  factoryOnly: boolean;
  onShowAdvanced: () => void;
}

function SettingsNavContent({
  activeHostServerId,
  activeQuery,
  appResultItems,
  bottomInsetStyle,
  compact,
  enableBuiltInDaemonOption,
  hasHosts,
  hostResultItems,
  onAddHost,
  onAppScopeLayout,
  onHostListLayout,
  onHostScopeLayout,
  onSelectHost,
  preferenceAppResultItems,
  priorityAppResultItems,
  recoveryItemStyle,
  remainingHostResultItems,
  renderAppItem,
  renderHostItem,
  setupHostResultItems,
  sortedHosts,
  supportAppResultItems,
  translate,
  factoryOnly,
  onShowAdvanced,
}: SettingsNavContentProps): ReactElement {
  const appList = (items: readonly AppNavItem[], includeHeader = true) =>
    items.length > 0 ? (
      <View style={styles.list} onLayout={includeHeader ? onAppScopeLayout : undefined}>
        {includeHeader ? (
          <Text accessibilityRole="header" style={styles.groupLabel}>
            {translate("settings.groups.app")}
          </Text>
        ) : null}
        <GroupedNavigationItems
          activeQuery={activeQuery}
          groups={APP_NAV_GROUPS}
          items={items}
          renderItem={renderAppItem}
          translate={translate}
        />
      </View>
    ) : null;
  const hostPicker = (
    <HostScopePicker
      activeServerId={activeHostServerId}
      hosts={sortedHosts}
      compact={compact}
      onSelectHost={onSelectHost}
      onAddHost={onAddHost}
      enableBuiltInDaemonOption={enableBuiltInDaemonOption}
    />
  );

  if (factoryOnly) {
    const factoryItems = appResultItems.filter((item) => !item.group);
    return (
      <View
        style={[styles.scrollContent, compact && styles.scrollContentCompact, bottomInsetStyle]}
      >
        {appList(factoryItems)}
        <View style={styles.list}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={translate("settings.groups.advanced")}
            onPress={onShowAdvanced}
            testID="settings-advanced"
            style={recoveryItemStyle}
          >
            <Text style={styles.recoveryLabel}>{translate("settings.groups.advanced")}</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  if (activeQuery) {
    return (
      <View
        style={[styles.scrollContent, compact && styles.scrollContentCompact, bottomInsetStyle]}
      >
        {appList(appResultItems)}
        {hasHosts ? (
          <View style={styles.hostScope} onLayout={onHostScopeLayout}>
            {hostPicker}
            {hostResultItems.length > 0 ? (
              <View style={styles.scopedList} onLayout={onHostListLayout}>
                <GroupedNavigationItems
                  activeQuery
                  groups={HOST_NAV_GROUPS}
                  items={hostResultItems}
                  renderItem={renderHostItem}
                  translate={translate}
                />
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
    );
  }

  if (hasHosts) {
    return (
      <View
        style={[styles.scrollContent, compact && styles.scrollContentCompact, bottomInsetStyle]}
      >
        <View style={styles.hostScope} onLayout={onHostScopeLayout}>
          {hostPicker}
          {setupHostResultItems.length > 0 ? (
            <View style={styles.scopedList} onLayout={onHostListLayout}>
              <GroupedNavigationItems
                groupsFirst
                activeQuery={false}
                groups={HOST_NAV_GROUPS}
                items={setupHostResultItems}
                renderItem={renderHostItem}
                translate={translate}
              />
            </View>
          ) : null}
        </View>
        {priorityAppResultItems.length > 0 || preferenceAppResultItems.length > 0 ? (
          <View style={styles.list} onLayout={onAppScopeLayout}>
            <Text accessibilityRole="header" style={styles.groupLabel}>
              {translate("settings.groups.app")}
            </Text>
            <GroupedNavigationItems
              activeQuery={false}
              groups={APP_NAV_GROUPS}
              items={priorityAppResultItems}
              renderItem={renderAppItem}
              translate={translate}
            />
            <GroupedNavigationItems
              activeQuery={false}
              groups={APP_NAV_GROUPS}
              items={preferenceAppResultItems}
              renderItem={renderAppItem}
              translate={translate}
            />
          </View>
        ) : null}
        {remainingHostResultItems.length > 0 ? (
          <View style={styles.hostScope}>
            <View style={styles.scopedList}>
              <GroupedNavigationItems
                groupsFirst
                activeQuery={false}
                groups={HOST_NAV_GROUPS}
                items={remainingHostResultItems}
                renderItem={renderHostItem}
                translate={translate}
              />
            </View>
          </View>
        ) : null}
        {supportAppResultItems.length > 0 ? appList(supportAppResultItems, false) : null}
      </View>
    );
  }

  return (
    <View style={[styles.scrollContent, compact && styles.scrollContentCompact, bottomInsetStyle]}>
      {appList(appResultItems)}
      {appResultItems.length > 0 ? <SidebarSeparator /> : null}
      <View style={styles.list}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={translate("settings.addHost")}
          onPress={onAddHost}
          testID="settings-add-host"
          style={recoveryItemStyle}
        >
          <ThemedPlus size={16} uniProps={mutedColorMapping} />
          <Text style={styles.recoveryLabel} numberOfLines={1}>
            {translate("settings.addHost")}
          </Text>
        </Pressable>
        {enableBuiltInDaemonOption.visible ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={translate("settings.enableBuiltInDaemon")}
            onPress={enableBuiltInDaemonOption.onPress}
            testID="settings-enable-built-in-daemon"
            style={recoveryItemStyle}
          >
            <ThemedServer size={16} uniProps={mutedColorMapping} />
            <Text style={styles.recoveryLabel} numberOfLines={1}>
              {translate("settings.enableBuiltInDaemon")}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

export function SettingsNav({
  view,
  onSelectSection,
  onSelectHostSection,
  onSelectHost,
  onAddHost,
  onBackToWorkspace,
  activeHostServerId,
  layout,
}: SettingsNavProps): ReactElement {
  const { t, i18n } = useTranslation();
  const [query, setQuery] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const showAdvanced = useCallback(() => setAdvancedOpen(true), []);
  const [highlightedIndex, setHighlightedIndex] = useState<number | null>(null);
  const inputRef = useRef<EditingTextInputHandle>(null);
  const scrollRef = useRef<ScrollView>(null);
  const rowLayoutsRef = useRef(new Map<string, { y: number; height: number }>());
  const scopeOffsetsRef = useRef({ app: 0, host: 0, hostList: 0 });
  const scrollOffsetRef = useRef(0);
  const scrollHeightRef = useRef(0);
  const hosts = useHosts();
  const localServerId = useLocalDaemonServerId();
  const sortedHosts = useSortedHosts(hosts, localServerId);
  const hasHosts = sortedHosts.length > 0;
  const enableBuiltInDaemonOption = useEnableBuiltInDaemonOption();
  const insets = useSafeAreaInsets();
  const compact = layout === "mobile";
  const runtime = runtimeForNav();
  const locale = i18n.resolvedLanguage;
  const translate = useCallback((key: string) => t(key), [t]);
  const appScope = useMemo(
    () => localizeScope(getVisibleAppNavItems(runtime), APP_NAV_GROUPS, translate, query, locale),
    [locale, query, runtime, translate],
  );
  const hostScope = useMemo(
    () =>
      localizeScope(
        hasHosts ? getVisibleHostNavItems(runtime) : [],
        HOST_NAV_GROUPS,
        translate,
        query,
        locale,
      ),
    [hasHosts, locale, query, runtime, translate],
  );
  const activeQuery = query.trim().length > 0;
  const appResultItems = useMemo(
    () =>
      appScope.filtered.items.flatMap((item) => {
        const declared = appScope.itemsById.get(item.id);
        return declared ? [declared] : [];
      }),
    [appScope],
  );
  const hostResultItems = useMemo(
    () =>
      hostScope.filtered.items.flatMap((item) => {
        const declared = hostScope.itemsById.get(item.id);
        return declared ? [declared] : [];
      }),
    [hostScope],
  );
  const priorityAppResultItems = useMemo(
    () => appResultItems.filter((item) => priorityAppItemIds.has(item.id)),
    [appResultItems],
  );
  const preferenceAppResultItems = useMemo(
    () =>
      appResultItems.filter((item) => !priorityAppItemIds.has(item.id) && item.group !== "support"),
    [appResultItems],
  );
  const supportAppResultItems = useMemo(
    () => appResultItems.filter((item) => item.group === "support"),
    [appResultItems],
  );
  const setupHostResultItems = useMemo(
    () => hostResultItems.filter((item) => item.group === "setup"),
    [hostResultItems],
  );
  const remainingHostResultItems = useMemo(
    () => hostResultItems.filter((item) => item.group !== "setup"),
    [hostResultItems],
  );
  const flattenedResults = useMemo(
    () => [
      ...appResultItems.map((item) => ({ scope: "app" as const, item })),
      ...hostResultItems.map((item) => ({ scope: "host" as const, item })),
    ],
    [appResultItems, hostResultItems],
  );
  const resultIdentity = flattenedResults.map(({ scope, item }) => `${scope}:${item.id}`).join("|");
  const highlightedResult =
    highlightedIndex === null ? null : (flattenedResults[highlightedIndex] ?? null);
  const highlightedLabel = getHighlightedLabel(
    highlightedResult,
    appScope.labelsById,
    hostScope.labelsById,
  );
  const shown = appScope.filtered.shown + hostScope.filtered.shown;
  const total = appScope.filtered.total + hostScope.filtered.total;
  const bottomInsetStyle = useMemo(() => ({ paddingBottom: insets.bottom }), [insets.bottom]);

  const clearFilter = useCallback(() => {
    setQuery("");
    setHighlightedIndex(null);
  }, []);

  useFocusEffect(
    useCallback(() => {
      clearFilter();
    }, [clearFilter]),
  );

  useEffect(() => {
    if (!activeQuery || flattenedResults.length === 0) {
      setHighlightedIndex(null);
      return;
    }
    setHighlightedIndex(0);
  }, [activeQuery, query, resultIdentity, flattenedResults.length]);

  const ensureHighlightedRowVisible = useCallback((identity: string) => {
    const layoutInfo = rowLayoutsRef.current.get(identity);
    if (!layoutInfo || scrollHeightRef.current <= 0) return;
    const isHostItem = identity.startsWith("host:");
    const scopeOffset = isHostItem
      ? scopeOffsetsRef.current.host + scopeOffsetsRef.current.hostList
      : scopeOffsetsRef.current.app;
    const top = scopeOffset + layoutInfo.y;
    const bottom = top + layoutInfo.height;
    const visibleTop = scrollOffsetRef.current;
    const visibleBottom = visibleTop + scrollHeightRef.current;
    if (top < visibleTop) {
      scrollRef.current?.scrollTo({ y: Math.max(0, top - 8), animated: false });
    } else if (bottom > visibleBottom) {
      scrollRef.current?.scrollTo({
        y: bottom - scrollHeightRef.current + 8,
        animated: false,
      });
    }
  }, []);

  useEffect(() => {
    if (!highlightedResult) return;
    ensureHighlightedRowVisible(`${highlightedResult.scope}:${highlightedResult.item.id}`);
  }, [ensureHighlightedRowVisible, highlightedResult]);

  const navigateHighlighted = useCallback(() => {
    if (!highlightedResult) return;
    clearFilter();
    if (highlightedResult.scope === "app") {
      onSelectSection(highlightedResult.item.id);
    } else {
      onSelectHostSection(highlightedResult.item.id);
    }
  }, [clearFilter, highlightedResult, onSelectHostSection, onSelectSection]);

  const handleKeyPress = useCallback(
    (event: NativeSyntheticEvent<TextInputKeyPressEventData>) => {
      const key = event.nativeEvent.key;
      if (key === "ArrowDown" || key === "ArrowUp") {
        if (!activeQuery || flattenedResults.length === 0) return;
        event.preventDefault();
        setHighlightedIndex((current) => {
          if (current === null) return key === "ArrowDown" ? 0 : flattenedResults.length - 1;
          const delta = key === "ArrowDown" ? 1 : -1;
          return (current + delta + flattenedResults.length) % flattenedResults.length;
        });
        return;
      }
      if (key === "Escape") {
        event.preventDefault();
        if (query.length > 0) {
          clearFilter();
        } else {
          inputRef.current?.blur();
        }
      }
    },
    [activeQuery, clearFilter, flattenedResults.length, query.length],
  );

  const handleSubmit = useCallback(() => navigateHighlighted(), [navigateHighlighted]);
  const handleSelectApp = useCallback(
    (section: SettingsSectionSlug) => {
      clearFilter();
      onSelectSection(section);
    },
    [clearFilter, onSelectSection],
  );
  const handleSelectHostSection = useCallback(
    (section: HostSectionSlug) => {
      clearFilter();
      onSelectHostSection(section);
    },
    [clearFilter, onSelectHostSection],
  );
  const handleSelectHost = useCallback(
    (serverId: string) => {
      clearFilter();
      onSelectHost(serverId);
    },
    [clearFilter, onSelectHost],
  );
  const selectAppItem = useCallback(
    (item: AppNavItem) => handleSelectApp(item.id),
    [handleSelectApp],
  );
  const selectHostItem = useCallback(
    (item: HostNavItem) => handleSelectHostSection(item.id),
    [handleSelectHostSection],
  );

  const selectedSectionId = view.kind === "section" ? view.section : null;
  const selectedHostSection = getSelectedHostSection(view);

  const registerRowLayout = useCallback(
    (identity: string) => (event: LayoutChangeEvent) => {
      const { y, height } = event.nativeEvent.layout;
      rowLayoutsRef.current.set(identity, { y, height });
    },
    [],
  );
  const handleScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    scrollOffsetRef.current = event.nativeEvent.contentOffset.y;
  }, []);
  const handleScrollLayout = useCallback((event: LayoutChangeEvent) => {
    scrollHeightRef.current = event.nativeEvent.layout.height;
  }, []);
  const handleAppScopeLayout = useCallback((event: LayoutChangeEvent) => {
    scopeOffsetsRef.current.app = event.nativeEvent.layout.y;
  }, []);
  const handleHostScopeLayout = useCallback((event: LayoutChangeEvent) => {
    scopeOffsetsRef.current.host = event.nativeEvent.layout.y;
  }, []);
  const handleHostListLayout = useCallback((event: LayoutChangeEvent) => {
    scopeOffsetsRef.current.hostList = event.nativeEvent.layout.y;
  }, []);

  const renderAppItem = useCallback(
    (item: AppNavItem) => {
      const identity = `app:${item.id}`;
      return (
        <SettingsNavItemButton
          key={identity}
          item={item}
          label={appScope.labelsById.get(item.id) ?? item.id}
          compact={compact}
          selected={selectedSectionId === item.id}
          highlighted={highlightedResult?.scope === "app" && highlightedResult.item.id === item.id}
          testID={`settings-nav-item-${item.id}`}
          onSelect={selectAppItem}
          onLayout={registerRowLayout(identity)}
        />
      );
    },
    [
      appScope.labelsById,
      compact,
      highlightedResult,
      registerRowLayout,
      selectAppItem,
      selectedSectionId,
    ],
  );
  const renderHostItem = useCallback(
    (item: HostNavItem) => {
      const identity = `host:${item.id}`;
      return (
        <SettingsNavItemButton
          key={identity}
          item={item}
          label={hostScope.labelsById.get(item.id) ?? item.id}
          compact={compact}
          selected={selectedHostSection === item.id}
          highlighted={highlightedResult?.scope === "host" && highlightedResult.item.id === item.id}
          testID={`settings-host-section-${item.id}`}
          onSelect={selectHostItem}
          onLayout={registerRowLayout(identity)}
        />
      );
    },
    [
      compact,
      highlightedResult,
      hostScope.labelsById,
      registerRowLayout,
      selectHostItem,
      selectedHostSection,
    ],
  );

  const recoveryItemStyle = useCallback(
    ({ hovered = false }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.recoveryItem,
      compact && styles.recoveryItemCompact,
      hovered && styles.recoveryItemHovered,
    ],
    [compact],
  );

  const body = (
    <>
      <SettingsNavContent
        activeHostServerId={activeHostServerId}
        activeQuery={activeQuery}
        appResultItems={appResultItems}
        bottomInsetStyle={bottomInsetStyle}
        compact={compact}
        enableBuiltInDaemonOption={enableBuiltInDaemonOption}
        hasHosts={hasHosts}
        hostResultItems={hostResultItems}
        onAddHost={onAddHost}
        onAppScopeLayout={handleAppScopeLayout}
        onHostListLayout={handleHostListLayout}
        onHostScopeLayout={handleHostScopeLayout}
        onSelectHost={handleSelectHost}
        preferenceAppResultItems={preferenceAppResultItems}
        priorityAppResultItems={priorityAppResultItems}
        recoveryItemStyle={recoveryItemStyle}
        remainingHostResultItems={remainingHostResultItems}
        renderAppItem={renderAppItem}
        renderHostItem={renderHostItem}
        setupHostResultItems={setupHostResultItems}
        sortedHosts={sortedHosts}
        supportAppResultItems={supportAppResultItems}
        translate={translate}
        factoryOnly={!advancedOpen && !activeQuery}
        onShowAdvanced={showAdvanced}
      />
      {activeQuery ? (
        <View style={styles.filterStatus} testID="settings-nav-filter-status">
          {highlightedLabel ? (
            <Text
              accessibilityLiveRegion="polite"
              style={styles.screenReaderStatus}
              testID="settings-nav-active-result"
            >
              {highlightedLabel}
            </Text>
          ) : null}
          {shown === 0 ? (
            <>
              <Text accessibilityLiveRegion="polite" style={styles.emptyText}>
                {t("settings.navFilter.empty")}
              </Text>
              <Button
                variant="ghost"
                size="sm"
                onPress={clearFilter}
                testID="settings-nav-filter-empty-clear"
              >
                {t("settings.navFilter.clear")}
              </Button>
            </>
          ) : null}
          <Text accessibilityLiveRegion="polite" style={styles.countText}>
            {t("settings.navFilter.count", { shown, total })}
          </Text>
        </View>
      ) : null}
    </>
  );

  const filter = (
    <View style={[styles.filterBar, compact && styles.filterBarCompact]}>
      <SearchField
        ref={inputRef}
        value={query}
        onChangeText={setQuery}
        onKeyPress={handleKeyPress}
        onSubmitEditing={handleSubmit}
        placeholder={t("settings.navFilter.placeholder")}
        clearAccessibilityLabel={t("settings.navFilter.clear")}
        testID="settings-nav-filter"
        clearTestID="settings-nav-filter-clear"
      />
    </View>
  );

  return (
    <View
      accessibilityLabel={t("settings.title")}
      role="navigation"
      style={compact ? styles.mobileContainer : styles.desktopContainer}
      testID="settings-sidebar"
    >
      {!compact ? (
        <View style={[styles.desktopInner, { paddingTop: insets.top }]}>
          <View style={styles.sidebarDragArea}>
            <TitlebarDragRegion />
            <WindowChromeSafeArea placement="below" />
            <SidebarHeaderRow
              icon={ArrowLeft}
              label={t("settings.backToWorkspace")}
              onPress={onBackToWorkspace}
              testID="settings-back-to-workspace"
            />
          </View>
          {filter}
          <ScrollView
            ref={scrollRef}
            style={styles.scrollBody}
            showsVerticalScrollIndicator={false}
            onLayout={handleScrollLayout}
            onScroll={handleScroll}
            scrollEventThrottle={16}
            testID="settings-sidebar-scroll-body"
          >
            {body}
          </ScrollView>
        </View>
      ) : (
        <>
          {filter}
          <ScrollView
            ref={scrollRef}
            style={styles.scrollBody}
            showsVerticalScrollIndicator={false}
            onLayout={handleScrollLayout}
            onScroll={handleScroll}
            scrollEventThrottle={16}
            testID="settings-sidebar-scroll-body"
          >
            {body}
          </ScrollView>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  desktopContainer: {
    width: SETTINGS_DESKTOP_SIDEBAR_WIDTH,
    borderRightWidth: theme.borderWidth[1],
    borderRightColor: theme.colors.border,
    backgroundColor: theme.colors.surfaceSidebar,
  },
  desktopInner: {
    flex: 1,
  },
  mobileContainer: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
  },
  sidebarDragArea: {
    position: "relative",
  },
  filterBar: {
    flexDirection: "row",
    paddingHorizontal: theme.spacing[4],
    paddingTop: theme.spacing[2],
    paddingBottom: theme.spacing[2],
  },
  filterBarCompact: {
    paddingHorizontal: theme.spacing[4],
  },
  scrollBody: {
    flex: 1,
  },
  scrollContent: {
    paddingBottom: theme.spacing[4],
  },
  scrollContentCompact: {
    paddingHorizontal: theme.spacing[2],
  },
  list: {
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    gap: theme.spacing[1],
  },
  hostScope: {
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
  },
  scopedList: {
    paddingTop: theme.spacing[1],
    gap: theme.spacing[1],
  },
  groupLabel: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foregroundMuted,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
  },
  subgroupLabel: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foregroundMuted,
    paddingHorizontal: theme.spacing[2],
    paddingTop: theme.spacing[3],
    paddingBottom: theme.spacing[1],
  },
  groupBlock: {
    gap: theme.spacing[1],
  },
  recoveryItem: {
    position: "relative",
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minHeight: 36,
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.lg,
  },
  recoveryItemCompact: {
    minHeight: 44,
  },
  recoveryItemHovered: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  recoveryLabel: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foregroundMuted,
    fontWeight: theme.fontWeight.normal,
    flex: 1,
  },
  filterStatus: {
    alignItems: "center",
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
  },
  emptyText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  countText: {
    color: theme.colors.foregroundExtraMuted,
    fontSize: theme.fontSize.sm,
  },
  screenReaderStatus: {
    position: "absolute",
    left: -10000,
    width: 1,
    height: 1,
    overflow: "hidden",
  },
}));
