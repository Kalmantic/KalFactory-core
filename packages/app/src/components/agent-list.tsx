import {
  View,
  Text,
  Pressable,
  Modal,
  RefreshControl,
  FlatList,
  type LayoutChangeEvent,
  type ListRenderItem,
  type PressableStateCallbackType,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  useCallback,
  useMemo,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactElement,
} from "react";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useIsCompactFormFactor } from "@/constants/layout";
import { formatAbsoluteTimestamp } from "@/utils/time";
import { useActivityTime } from "@/hooks/use-compact-time-ago";
import { isWeb } from "@/constants/platform";
import { type AggregatedAgent } from "@/hooks/use-aggregated-agents";
import { useSessionStore } from "@/stores/session-store";
import { Archive, ChevronRight } from "lucide-react-native";
import { getProviderIcon } from "@/components/provider-icons";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { toArchiveKey, useArchiveAgent, useArchiveAgentFailures } from "@/hooks/use-archive-agent";
import { ArchiveAgentFailureAlert } from "@/components/archive-agent-failure-alert";
import { HighlightedText } from "@/components/ui/highlighted-text";
import { StatusBadge, type StatusBadgeVariant } from "@/components/ui/status-badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { subscribeToRelativeTimeTick } from "@/utils/relative-time-ticker";
import {
  agentDateSectionKey,
  currentLocalDayOrdinal,
  type AgentDateSectionKey,
} from "./agent-date-section";
import type { AgentSearchMatch } from "@openkals/protocol/messages";
import type { MatchRange } from "@openkals/protocol/search/text-match";

interface AgentListProps {
  agents: AggregatedAgent[];
  showCheckoutInfo?: boolean;
  isRefreshing?: boolean;
  onRefresh?: () => void;
  selectedAgentId?: string;
  onAgentSelect?: () => void;
  listFooterComponent?: ReactElement | null;
  showAttentionIndicator?: boolean;
  showHostColumn?: boolean;
  /**
   * Where a search matched each row, keyed by `serverId:agentId`. Rows mark the
   * spans so the list can explain why a result is in it — the subsequence and
   * typo tiers match characters the eye would not find on its own.
   */
  searchMatchesByAgentKey?: Record<string, AgentSearchMatch[]>;
  /**
   * Renders one flat list in the given order instead of grouping by day. Day
   * headings claim the list is chronological, which is a lie once the caller
   * has ordered it by something else — relevance, for instance.
   */
  flat?: boolean;
}

const DATE_SECTION_ORDER = [
  "today",
  "yesterday",
  "thisWeek",
  "thisMonth",
  "older",
] as const satisfies readonly AgentDateSectionKey[];

const PROJECT_COLUMN_WIDTH = 132;
const HOST_COLUMN_WIDTH = 120;
const TIME_COLUMN_FONT_UNITS = 9.5;
const TITLE_RAIL_FONT_UNITS = 8;
type FlatListItem =
  | { type: "header"; key: string; section: AgentDateSectionKey }
  | { type: "agent"; key: string; agent: AggregatedAgent };

function formatDateSectionLabel(t: TFunction, section: AgentDateSectionKey): string {
  switch (section) {
    case "today":
      return t("agentList.dateSections.today");
    case "yesterday":
      return t("agentList.dateSections.yesterday");
    case "thisWeek":
      return t("agentList.dateSections.thisWeek");
    case "thisMonth":
      return t("agentList.dateSections.thisMonth");
    case "older":
      return t("agentList.dateSections.older");
  }
}

function SessionBadge({
  label,
  icon,
  tone = "neutral",
}: {
  label: string;
  icon?: ReactElement;
  tone?: "neutral" | "warning" | "danger";
}) {
  let variant: StatusBadgeVariant = "muted";
  if (tone === "warning") variant = "warning";
  else if (tone === "danger") variant = "error";
  return <StatusBadge label={label} variant={variant} leading={icon} />;
}

function WorkspaceTitlePrefix({
  visible,
  workspaceName,
  ranges,
  testID,
  iconSize,
  color,
}: {
  visible: boolean;
  workspaceName: string;
  ranges?: readonly MatchRange[];
  testID: string;
  iconSize: number;
  color: string;
}) {
  if (!visible) {
    return null;
  }

  return (
    <>
      <HighlightedText
        text={workspaceName}
        ranges={ranges}
        style={styles.workspaceTitleText}
        numberOfLines={1}
        testID={testID}
      />
      <ChevronRight size={iconSize} color={color} />
    </>
  );
}

function SessionRowBadges({
  agent,
  archivedIcon,
  pendingPermissionCount,
  showDesktopAttention,
}: {
  agent: AggregatedAgent;
  archivedIcon: ReactElement;
  pendingPermissionCount: number;
  showDesktopAttention: boolean;
}) {
  const { t } = useTranslation();
  return (
    <>
      {agent.archivedAt ? (
        <SessionBadge label={t("agentList.badges.archived")} icon={archivedIcon} />
      ) : null}
      {pendingPermissionCount > 0 ? (
        <SessionBadge
          label={t("agentList.badges.pending", { count: pendingPermissionCount })}
          tone="warning"
        />
      ) : null}
      {showDesktopAttention ? (
        <SessionBadge label={t("agentList.badges.attention")} tone="danger" />
      ) : null}
    </>
  );
}

function SessionRowTrailingAttention({
  isMobile,
  showAttentionIndicator,
  requiresAttention,
}: {
  isMobile: boolean;
  showAttentionIndicator: boolean;
  requiresAttention: boolean | undefined;
}) {
  const { t } = useTranslation();
  if (!isMobile || !showAttentionIndicator || !requiresAttention) {
    return null;
  }
  return (
    <View style={styles.rowTrailing}>
      <SessionBadge label={t("agentList.badges.attention")} tone="danger" />
    </View>
  );
}

/** The minute clock belongs to this leaf, not the History row or its sorted list. */
function SessionActivityTime({
  date,
  isMobile,
  inline = false,
}: {
  date: Date | null;
  isMobile: boolean;
  inline?: boolean;
}) {
  const [isFocused, setIsFocused] = useState(false);
  const handleFocus = useCallback(() => setIsFocused(true), []);
  const handleBlur = useCallback(() => setIsFocused(false), []);
  const handleKeyEvent = useCallback((event: KeyboardEvent) => {
    // The disclosure is not a second row action. React Native Web's parent
    // Pressable otherwise handles these bubbling keys as row activation.
    if (event.key !== "Enter" && event.key !== " ") return;
    event.stopPropagation();
    if (event.key === " ") event.preventDefault();
  }, []);
  const validDate = date && Number.isFinite(date.getTime()) ? date : null;
  const relative = useActivityTime(validDate);
  const absolute = validDate ? formatAbsoluteTimestamp(validDate) : null;
  const description = absolute ? `${relative}, ${absolute}` : relative;
  const text = (
    <Text
      style={[
        isMobile && styles.sessionMetaText,
        !isMobile && !inline && styles.columnMetaFixed,
        !isMobile && inline && styles.stackedMetaText,
      ]}
      numberOfLines={isMobile ? undefined : 1}
      testID="session-activity-time"
      accessibilityLabel={description}
    >
      {relative}
    </Text>
  );

  // Compact web and native keep the containing row's only press action. The
  // desktop timestamp is a plain focus target, never a nested Pressable.
  if (isMobile || !isWeb || !absolute) return text;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <View
          testID="session-activity-trigger"
          tabIndex={0}
          focusable
          accessible
          accessibilityRole="text"
          accessibilityLabel={description}
          onFocus={handleFocus}
          onBlur={handleBlur}
          {...(isWeb ? { onKeyDown: handleKeyEvent, onKeyUp: handleKeyEvent } : {})}
          style={[styles.timestampTrigger, isFocused && styles.timestampTriggerFocused]}
        >
          {text}
        </View>
      </TooltipTrigger>
      <TooltipContent side="top" align="end" offset={8} testID="session-activity-tooltip">
        <Text style={styles.absoluteTime}>{absolute}</Text>
      </TooltipContent>
    </Tooltip>
  );
}

function SessionRowDesktopMetadata({
  agent,
  projectName,
  branch,
  showHostColumn,
  stackMetadata,
  rangesFor,
}: {
  agent: AggregatedAgent;
  projectName: string;
  branch: string;
  showHostColumn: boolean;
  stackMetadata: boolean;
  rangesFor: (field: AgentSearchMatch["field"]) => AgentSearchMatch["ranges"] | undefined;
}) {
  const metadataStyle = stackMetadata ? styles.stackedMetaText : styles.columnMeta;
  const hostStyle = stackMetadata ? styles.stackedMetaText : styles.columnMetaHost;
  return (
    <>
      <HighlightedText
        text={projectName}
        ranges={rangesFor("project")}
        style={metadataStyle}
        numberOfLines={1}
        testID={`agent-row-project-${agent.serverId}-${agent.id}`}
      />
      {showHostColumn ? (
        <Text style={hostStyle} numberOfLines={1}>
          {agent.serverLabel}
        </Text>
      ) : null}
      <HighlightedText
        text={branch}
        ranges={rangesFor("branch")}
        style={metadataStyle}
        numberOfLines={1}
        testID={`agent-row-branch-${agent.serverId}-${agent.id}`}
      />
      <SessionActivityTime date={agent.lastActivityAt} isMobile={false} inline={stackMetadata} />
    </>
  );
}

function SessionRow({
  agent,
  searchMatches,
  isMobile,
  stackMetadata,
  selectedAgentId,
  showAttentionIndicator,
  showHostColumn,
  onPress,
  onLongPress,
}: {
  agent: AggregatedAgent;
  searchMatches?: readonly AgentSearchMatch[];
  isMobile: boolean;
  stackMetadata: boolean;
  selectedAgentId?: string;
  showAttentionIndicator: boolean;
  showHostColumn: boolean;
  onPress: (agent: AggregatedAgent) => void;
  onLongPress: (agent: AggregatedAgent) => void;
}) {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const agentKey = `${agent.serverId}:${agent.id}`;
  const isSelected = selectedAgentId === agentKey;
  const projectName = agent.projectPlacement?.projectName ?? "";
  const branch = agent.projectPlacement?.checkout.currentBranch ?? "";
  const workspaceName = agent.projectPlacement?.workspaceName ?? "";
  const ProviderIcon = getProviderIcon(agent.provider);
  const pendingPermissionCount = agent.pendingPermissionCount ?? 0;
  const rangesFor = useCallback(
    (field: AgentSearchMatch["field"]) =>
      searchMatches?.find((match) => match.field === field)?.ranges,
    [searchMatches],
  );

  const pressableStyle = useCallback(
    ({ pressed, hovered = false }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.row,
      isSelected && styles.rowSelected,
      Boolean(hovered) && styles.rowHovered,
      pressed && styles.rowPressed,
    ],
    [isSelected],
  );

  const handlePress = useCallback(() => onPress(agent), [onPress, agent]);
  const handleLongPress = useCallback(() => onLongPress(agent), [onLongPress, agent]);

  const sessionTitleStyle = useMemo(
    () => [styles.sessionTitle, isSelected && styles.sessionTitleHighlighted],
    [isSelected],
  );

  const archivedIcon = useMemo(
    () => <Archive size={theme.fontSize.sm} color={theme.colors.foregroundMuted} />,
    [theme.fontSize.sm, theme.colors.foregroundMuted],
  );
  const showDesktopAttention =
    !isMobile && showAttentionIndicator && Boolean(agent.requiresAttention);
  const desktopMetadata = (
    <SessionRowDesktopMetadata
      agent={agent}
      projectName={projectName}
      branch={branch}
      showHostColumn={showHostColumn}
      stackMetadata={stackMetadata}
      rangesFor={rangesFor}
    />
  );

  return (
    <Pressable
      style={pressableStyle}
      onPress={handlePress}
      onLongPress={handleLongPress}
      testID={`agent-row-${agent.serverId}-${agent.id}`}
    >
      <View style={styles.rowContent}>
        <View style={styles.rowTitleRow}>
          <WorkspaceTitlePrefix
            visible={!isMobile && Boolean(workspaceName)}
            workspaceName={workspaceName}
            ranges={rangesFor("workspace")}
            testID={`agent-row-workspace-${agent.serverId}-${agent.id}`}
            iconSize={theme.iconSize.xs}
            color={theme.colors.foregroundMuted}
          />
          <View style={styles.providerIconWrap}>
            <ProviderIcon size={theme.iconSize.sm} color={theme.colors.foregroundMuted} />
          </View>
          <HighlightedText
            text={agent.title || t("agentList.fallbackTitle")}
            ranges={agent.title ? rangesFor("title") : undefined}
            style={sessionTitleStyle}
            numberOfLines={1}
          />
          <SessionRowBadges
            agent={agent}
            archivedIcon={archivedIcon}
            pendingPermissionCount={pendingPermissionCount}
            showDesktopAttention={showDesktopAttention}
          />
        </View>
        {isMobile ? (
          <View style={styles.rowMetaRow}>
            <HighlightedText
              text={projectName}
              ranges={rangesFor("project")}
              style={styles.sessionMetaText}
              numberOfLines={1}
              testID={`agent-row-project-${agent.serverId}-${agent.id}`}
            />
            <Text style={styles.sessionMetaSeparator}>·</Text>
            <HighlightedText
              text={branch}
              ranges={rangesFor("branch")}
              style={styles.sessionMetaText}
              numberOfLines={1}
              testID={`agent-row-branch-${agent.serverId}-${agent.id}`}
            />
            <Text style={styles.sessionMetaSeparator}>·</Text>
            <HighlightedText
              text={workspaceName}
              ranges={rangesFor("workspace")}
              style={styles.sessionMetaText}
              numberOfLines={1}
              testID={`agent-row-workspace-${agent.serverId}-${agent.id}`}
            />
            <Text style={styles.sessionMetaSeparator}>·</Text>
            <SessionActivityTime date={agent.lastActivityAt} isMobile />
            {showHostColumn && agent.serverLabel ? (
              <>
                <Text style={styles.sessionMetaSeparator}>·</Text>
                <Text style={styles.sessionMetaText} numberOfLines={1}>
                  {agent.serverLabel}
                </Text>
              </>
            ) : null}
          </View>
        ) : null}
        {!isMobile && stackMetadata ? (
          <View style={styles.stackedMetaRow} testID="session-activity-stacked-meta">
            {desktopMetadata}
          </View>
        ) : null}
      </View>
      {!isMobile && !stackMetadata ? (
        <View style={styles.rowColumns} testID="session-activity-columns">
          {desktopMetadata}
        </View>
      ) : null}
      <SessionRowTrailingAttention
        isMobile={isMobile}
        showAttentionIndicator={showAttentionIndicator}
        requiresAttention={agent.requiresAttention}
      />
    </Pressable>
  );
}

export function AgentList({
  agents,
  isRefreshing = false,
  onRefresh,
  selectedAgentId,
  onAgentSelect,
  listFooterComponent,
  showAttentionIndicator = true,
  showHostColumn = false,
  searchMatchesByAgentKey,
  flat = false,
}: AgentListProps) {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const [actionAgent, setActionAgent] = useState<AggregatedAgent | null>(null);
  const [listWidth, setListWidth] = useState<number | null>(null);
  const isMobile = useIsCompactFormFactor();
  const { archiveAgent } = useArchiveAgent();
  const archiveFailures = useArchiveAgentFailures();
  const subscribeToLocalDay = useCallback(
    (onStoreChange: () => void) =>
      flat ? () => undefined : subscribeToRelativeTimeTick("minute", onStoreChange),
    [flat],
  );
  const todayOrdinal = useSyncExternalStore(
    subscribeToLocalDay,
    currentLocalDayOrdinal,
    currentLocalDayOrdinal,
  );
  const requiredDesktopWidth =
    2 * (theme.spacing[6] + theme.spacing[3]) +
    2 * PROJECT_COLUMN_WIDTH +
    (showHostColumn ? HOST_COLUMN_WIDTH + theme.spacing[4] : 0) +
    theme.fontSize.base * (TIME_COLUMN_FONT_UNITS + TITLE_RAIL_FONT_UNITS) +
    (showHostColumn ? 3 : 2) * theme.spacing[3];
  const stackMetadata = !isMobile && (listWidth === null || listWidth < requiredDesktopWidth);
  const handleListLayout = useCallback((event: LayoutChangeEvent) => {
    const width = event.nativeEvent.layout.width;
    setListWidth((previous) => (previous === width ? previous : width));
  }, []);

  const actionClient = useSessionStore((state) =>
    actionAgent?.serverId ? (state.sessions[actionAgent.serverId]?.client ?? null) : null,
  );

  const isActionSheetVisible = actionAgent !== null;
  const isActionDaemonUnavailable = Boolean(actionAgent?.serverId && !actionClient);

  const handleAgentPress = useCallback(
    (agent: AggregatedAgent) => {
      if (isActionSheetVisible) {
        return;
      }

      const serverId = agent.serverId;
      const agentId = agent.id;

      onAgentSelect?.();
      navigateToAgent({
        serverId,
        agentId,
        workspaceId: agent.workspaceId,
        pin: true,
      });
    },
    [isActionSheetVisible, onAgentSelect],
  );

  const handleAgentLongPress = useCallback(
    (agent: AggregatedAgent) => {
      const isRunning = agent.status === "running";
      if (isRunning) {
        setActionAgent(agent);
        return;
      }

      const client = useSessionStore.getState().sessions[agent.serverId]?.client ?? null;
      if (!client) {
        setActionAgent(agent);
        return;
      }
      void archiveAgent({ serverId: agent.serverId, agentId: agent.id }).catch(() => {});
    },
    [archiveAgent],
  );

  const handleCloseActionSheet = useCallback(() => {
    setActionAgent(null);
  }, []);

  const handleArchiveAgent = useCallback(() => {
    if (!actionAgent || !actionClient) {
      return;
    }
    // Timeout errors are swallowed — the daemon will still process the archive
    void archiveAgent({ serverId: actionAgent.serverId, agentId: actionAgent.id }).catch(() => {});
    setActionAgent(null);
  }, [actionAgent, actionClient, archiveAgent]);

  const flatItems = useMemo((): FlatListItem[] => {
    if (flat) {
      return agents.map((agent) => ({
        type: "agent" as const,
        key: `${agent.serverId}:${agent.id}`,
        agent,
      }));
    }

    const buckets = new Map<AgentDateSectionKey, AggregatedAgent[]>();
    for (const agent of agents) {
      const section = agentDateSectionKey(agent.lastActivityAt, todayOrdinal);
      const existing = buckets.get(section) ?? [];
      existing.push(agent);
      buckets.set(section, existing);
    }

    const result: FlatListItem[] = [];
    for (const section of DATE_SECTION_ORDER) {
      const data = buckets.get(section);
      if (!data || data.length === 0) {
        continue;
      }
      result.push({ type: "header", key: `header:${section}`, section });
      for (const agent of data) {
        result.push({ type: "agent", key: `${agent.serverId}:${agent.id}`, agent });
      }
    }
    return result;
  }, [agents, flat, todayOrdinal]);

  const renderItem: ListRenderItem<FlatListItem> = useCallback(
    ({ item }) => {
      if (item.type === "header") {
        return (
          <View style={styles.sectionHeading}>
            <Text style={styles.sectionTitle}>{formatDateSectionLabel(t, item.section)}</Text>
          </View>
        );
      }
      return (
        <View>
          <SessionRow
            agent={item.agent}
            searchMatches={searchMatchesByAgentKey?.[item.key]}
            isMobile={isMobile}
            stackMetadata={stackMetadata}
            selectedAgentId={selectedAgentId}
            showAttentionIndicator={showAttentionIndicator}
            showHostColumn={showHostColumn}
            onPress={handleAgentPress}
            onLongPress={handleAgentLongPress}
          />
          {archiveFailures[
            toArchiveKey({ serverId: item.agent.serverId, agentId: item.agent.id })
          ] ? (
            <ArchiveAgentFailureAlert
              serverId={item.agent.serverId}
              agentId={item.agent.id}
              failure={
                archiveFailures[
                  toArchiveKey({ serverId: item.agent.serverId, agentId: item.agent.id })
                ]
              }
            />
          ) : null}
        </View>
      );
    },
    [
      handleAgentLongPress,
      handleAgentPress,
      archiveFailures,
      isMobile,
      stackMetadata,
      searchMatchesByAgentKey,
      selectedAgentId,
      showAttentionIndicator,
      showHostColumn,
      t,
    ],
  );

  const keyExtractor = useCallback((item: FlatListItem) => item.key, []);

  const refreshColors = useMemo(
    () => [theme.colors.foregroundMuted],
    [theme.colors.foregroundMuted],
  );
  const sheetContainerStyle = useMemo(
    () => [styles.sheetContainer, { paddingBottom: Math.max(insets.bottom, theme.spacing[6]) }],
    [insets.bottom, theme.spacing],
  );
  const sheetArchiveTextStyle = useMemo(
    () => [styles.sheetArchiveText, isActionDaemonUnavailable && styles.sheetArchiveTextDisabled],
    [isActionDaemonUnavailable],
  );
  const sheetArchiveButtonStyle = useMemo(
    () => [
      styles.sheetButton,
      isActionDaemonUnavailable ? styles.sheetArchiveButtonDisabled : styles.sheetArchiveButton,
      isActionDaemonUnavailable && styles.sheetButtonDisabled,
    ],
    [isActionDaemonUnavailable],
  );

  const refreshControl = useMemo(
    () =>
      onRefresh ? (
        <RefreshControl
          refreshing={isRefreshing}
          onRefresh={onRefresh}
          tintColor={theme.colors.foregroundMuted}
          colors={refreshColors}
        />
      ) : undefined,
    [onRefresh, isRefreshing, theme.colors.foregroundMuted, refreshColors],
  );

  return (
    <>
      <FlatList
        data={flatItems}
        style={styles.list}
        onLayout={handleListLayout}
        extraData={stackMetadata}
        contentContainerStyle={styles.listContent}
        keyExtractor={keyExtractor}
        renderItem={renderItem}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        ListFooterComponent={listFooterComponent}
        refreshControl={refreshControl}
      />

      <Modal
        visible={isActionSheetVisible}
        animationType="fade"
        transparent
        onRequestClose={handleCloseActionSheet}
      >
        <View style={styles.sheetOverlay}>
          <Pressable style={styles.sheetBackdrop} onPress={handleCloseActionSheet} />
          <View style={sheetContainerStyle}>
            <View style={styles.sheetHandle} />
            <Text style={styles.sheetTitle}>
              {isActionDaemonUnavailable
                ? t("agentList.archiveSheet.hostOffline")
                : t("agentList.archiveSheet.runningAgent")}
            </Text>
            <View style={styles.sheetButtonRow}>
              <Pressable
                style={[styles.sheetButton, styles.sheetCancelButton]}
                onPress={handleCloseActionSheet}
                testID="agent-action-cancel"
              >
                <Text style={styles.sheetCancelText}>{t("common.actions.cancel")}</Text>
              </Pressable>
              <Pressable
                disabled={isActionDaemonUnavailable}
                style={sheetArchiveButtonStyle}
                onPress={handleArchiveAgent}
                testID="agent-action-archive"
              >
                <Text style={sheetArchiveTextStyle}>{t("agentList.archiveSheet.archive")}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  list: {
    flex: 1,
    minHeight: 0,
  },
  listContent: {
    paddingHorizontal: {
      xs: theme.spacing[3],
      md: theme.spacing[6],
    },
    paddingTop: theme.spacing[4],
    paddingBottom: theme.spacing[6],
    gap: theme.spacing[1],
  },
  sectionHeading: {
    marginTop: theme.spacing[2],
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
    paddingHorizontal: theme.spacing[3],
    marginBottom: theme.spacing[2],
  },
  sectionTitle: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foregroundMuted,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: {
      xs: theme.borderRadius.lg,
      md: 0,
    },
    marginBottom: {
      xs: theme.spacing[1],
      md: 0,
    },
  },
  rowContent: {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
  },
  rowTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "nowrap",
    gap: theme.spacing[2],
    overflow: "hidden",
  },
  providerIconWrap: {
    width: theme.iconSize.md,
    alignItems: "center",
    justifyContent: "center",
  },
  workspaceTitleText: {
    flexShrink: 0,
    maxWidth: 220,
    fontSize: theme.fontSize.base,
    color: theme.colors.foregroundMuted,
  },
  rowMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: theme.spacing[1],
    marginTop: 2,
  },
  rowTrailing: {
    marginLeft: theme.spacing[2],
  },
  rowSelected: {
    backgroundColor: theme.colors.surface2,
  },
  rowHovered: {
    backgroundColor: theme.colors.surface1,
  },
  rowPressed: {
    backgroundColor: theme.colors.surface2,
  },
  sessionTitle: {
    flexShrink: 1,
    minWidth: 0,
    fontSize: theme.fontSize.base,
    fontWeight: "400",
    color: theme.colors.foreground,
    opacity: 0.86,
  },
  sessionTitleHighlighted: {
    opacity: 1,
  },
  sessionMetaText: {
    maxWidth: "100%",
    fontSize: theme.fontSize.base,
    color: theme.colors.foregroundMuted,
  },
  sessionMetaSeparator: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foregroundMuted,
    opacity: 0.7,
  },
  rowColumns: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 0,
    gap: theme.spacing[3],
  },
  stackedMetaRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    minWidth: 0,
    width: "100%",
    gap: theme.spacing[3],
    marginTop: theme.spacing[1],
  },
  stackedMetaText: {
    maxWidth: "100%",
    flexShrink: 0,
    fontSize: theme.fontSize.base,
    color: theme.colors.foregroundMuted,
  },
  columnMeta: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foregroundMuted,
    flexShrink: 0,
    width: PROJECT_COLUMN_WIDTH,
  },
  columnMetaFixed: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foregroundMuted,
    flexShrink: 0,
    // "Time unavailable" must remain legible at the largest supported base
    // size; a fixed 72px column silently clipped both it and fresh prose.
    width: theme.fontSize.base * TIME_COLUMN_FONT_UNITS,
    textAlign: "right" as const,
  },
  timestampTrigger: {
    flexShrink: 0,
  },
  timestampTriggerFocused: {
    outlineWidth: 2,
    outlineStyle: "solid",
    outlineColor: theme.colors.foreground,
    outlineOffset: 2,
  },
  absoluteTime: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  columnMetaHost: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foregroundMuted,
    flexShrink: 0,
    width: HOST_COLUMN_WIDTH,
    marginLeft: theme.spacing[4],
    textAlign: "right" as const,
  },
  sheetOverlay: {
    flex: 1,
    justifyContent: "flex-end",
  },
  sheetBackdrop: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: "rgba(0,0,0,0.35)",
  },
  sheetContainer: {
    backgroundColor: theme.colors.surface2,
    borderTopLeftRadius: theme.borderRadius["2xl"],
    borderTopRightRadius: theme.borderRadius["2xl"],
    paddingHorizontal: theme.spacing[6],
    paddingTop: theme.spacing[4],
    gap: theme.spacing[4],
  },
  sheetHandle: {
    alignSelf: "center",
    width: 40,
    height: 4,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.foregroundMuted,
    opacity: 0.3,
  },
  sheetTitle: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
    color: theme.colors.foreground,
    textAlign: "center",
  },
  sheetButtonRow: {
    flexDirection: "row",
    gap: theme.spacing[3],
  },
  sheetButton: {
    flex: 1,
    borderRadius: theme.borderRadius.lg,
    paddingVertical: theme.spacing[4],
    alignItems: "center",
    justifyContent: "center",
  },
  sheetArchiveButton: {
    backgroundColor: theme.colors.destructive,
  },
  sheetArchiveButtonDisabled: {
    backgroundColor: theme.colors.surface1,
  },
  sheetButtonDisabled: {
    opacity: theme.opacity[50],
  },
  sheetArchiveText: {
    color: theme.colors.destructiveForeground,
    fontWeight: theme.fontWeight.semibold,
    fontSize: theme.fontSize.base,
  },
  sheetArchiveTextDisabled: {
    color: theme.colors.foreground,
  },
  sheetCancelButton: {
    backgroundColor: theme.colors.surface1,
  },
  sheetCancelText: {
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.semibold,
    fontSize: theme.fontSize.base,
  },
}));
