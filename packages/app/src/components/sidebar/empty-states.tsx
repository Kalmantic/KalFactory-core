import React, { useCallback, useMemo, useState } from "react";
import { router, usePathname, type Href } from "expo-router";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { SidebarAgentListSkeleton } from "@/components/sidebar-agent-list-skeleton";
import { buildRunModeChatRoute } from "@/plugins/run-mode/run-mode-route";
import { FACTORY_PLUGIN_ID } from "@/plugins/run-mode/factory-run-launch";
import { hostIdFromPathname } from "@/plugins/routes";
import { useInstalledPlugins } from "@/plugins/registry";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";
import { useSidebarModel } from "./sidebar-model";
import {
  getHostRuntimeStore,
  useHostRuntimeConnectionStatus,
  useHostRuntimeConnectionStatuses,
  useHostRuntimeIsRetryingConnection,
  useHostRuntimeSnapshot,
  useHosts,
  type HostRuntimeConnectionStatus,
} from "@/runtime/host-runtime";
import { hasOnlyUnavailableHostConnections, isSidebarHostUnavailable } from "./host-offline-model";

const NO_CONNECTION_STATUSES = new Map<string, HostRuntimeConnectionStatus>();

function isZeroRowsHostUnavailable({
  status,
  connectionEpoch,
  retrying,
  connectionIds,
  probes,
}: {
  status: HostRuntimeConnectionStatus;
  connectionEpoch: number;
  retrying: boolean;
  connectionIds: readonly string[];
  probes: ReadonlyMap<string, { status: string }> | null;
}): boolean {
  return (
    isSidebarHostUnavailable({ status, connectionEpoch, retrying }) ||
    (status === "connecting" && hasOnlyUnavailableHostConnections(connectionIds, probes))
  );
}

/** Each branch owns one host subscription; the leaf decides when an empty claim is safe. */
export function SidebarAllHostZeroRowsState({
  hosts,
  isInitialLoad,
  onAddProject,
}: {
  hosts: readonly { serverId: string; label: string; connections: readonly { id: string }[] }[];
  isInitialLoad: boolean;
  onAddProject?: (preferredHostId?: string) => void;
}) {
  return (
    <SidebarAllHostZeroRowsBranch
      hosts={hosts}
      index={0}
      hasUnavailableHost={false}
      hasPendingHost={false}
      isInitialLoad={isInitialLoad}
      onAddProject={onAddProject}
    />
  );
}

/** A presented project exists, but status grouping has no workspace row to navigate from. */
export function SidebarStatusNoWorkspacesState({
  isInitialLoad,
  hasActiveRowFilter,
  offlineHostId,
}: {
  isInitialLoad: boolean;
  hasActiveRowFilter: boolean;
  offlineHostId: string | null;
}) {
  const hostFilters = useSidebarViewStore((state) => state.hostFilters);
  const setGroupMode = useSidebarViewStore((state) => state.setGroupMode);
  const registeredHosts = useHosts();
  const scopedHosts = useMemo(
    () =>
      hostFilters.length === 0
        ? registeredHosts
        : registeredHosts.filter((host) => hostFilters.includes(host.serverId)),
    [hostFilters, registeredHosts],
  );
  const viewProjects = useCallback(() => setGroupMode("project"), [setGroupMode]);
  return (
    <SidebarStatusNoWorkspacesBranch
      hosts={scopedHosts}
      index={0}
      hasUnavailableHost={false}
      hasPendingHost={hostFilters.length > 0 && scopedHosts.length !== hostFilters.length}
      isInitialLoad={isInitialLoad}
      hasActiveRowFilter={hasActiveRowFilter}
      offlineHostId={offlineHostId}
      singleSelectedHost={hostFilters.length === 1}
      onViewProjects={viewProjects}
    />
  );
}

function SidebarStatusNoWorkspacesBranch({
  hosts,
  index,
  hasUnavailableHost,
  hasPendingHost,
  isInitialLoad,
  hasActiveRowFilter,
  offlineHostId,
  singleSelectedHost,
  onViewProjects,
}: {
  hosts: readonly { serverId: string; label: string; connections: readonly { id: string }[] }[];
  index: number;
  hasUnavailableHost: boolean;
  hasPendingHost: boolean;
  isInitialLoad: boolean;
  hasActiveRowFilter: boolean;
  offlineHostId: string | null;
  singleSelectedHost: boolean;
  onViewProjects: () => void;
}) {
  const host = hosts[index];
  if (!host) {
    if (hasUnavailableHost) return null;
    if (isInitialLoad || hasPendingHost || hosts.length === 0) {
      return <SidebarAgentListSkeleton />;
    }
    return hasActiveRowFilter ? (
      <SidebarFilterEmptyState />
    ) : (
      <SidebarStatusNoWorkspacesContent onViewProjects={onViewProjects} />
    );
  }
  return (
    <SidebarStatusNoWorkspacesHost
      key={host.serverId}
      host={host}
      hosts={hosts}
      index={index}
      hasUnavailableHost={hasUnavailableHost}
      hasPendingHost={hasPendingHost}
      isInitialLoad={isInitialLoad}
      hasActiveRowFilter={hasActiveRowFilter}
      offlineHostId={offlineHostId}
      singleSelectedHost={singleSelectedHost}
      onViewProjects={onViewProjects}
    />
  );
}

function SidebarStatusNoWorkspacesHost({
  host,
  hosts,
  index,
  hasUnavailableHost,
  hasPendingHost,
  isInitialLoad,
  hasActiveRowFilter,
  offlineHostId,
  singleSelectedHost,
  onViewProjects,
}: {
  host: { serverId: string; label: string; connections: readonly { id: string }[] };
  hosts: readonly { serverId: string; label: string; connections: readonly { id: string }[] }[];
  index: number;
  hasUnavailableHost: boolean;
  hasPendingHost: boolean;
  isInitialLoad: boolean;
  hasActiveRowFilter: boolean;
  offlineHostId: string | null;
  singleSelectedHost: boolean;
  onViewProjects: () => void;
}) {
  const snapshot = useHostRuntimeSnapshot(host.serverId);
  const retrying = useHostRuntimeIsRetryingConnection(host.serverId);
  const status = snapshot?.connectionStatus ?? "connecting";
  const unavailable = isZeroRowsHostUnavailable({
    status,
    connectionEpoch: snapshot?.connectionEpoch ?? 0,
    retrying,
    connectionIds: host.connections.map((connection) => connection.id),
    probes: snapshot?.probeByConnectionId ?? null,
  });
  const outerNoticeOwnsUnavailable =
    offlineHostId === host.serverId ||
    (!singleSelectedHost &&
      isSidebarHostUnavailable({
        status,
        connectionEpoch: snapshot?.connectionEpoch ?? 0,
        retrying,
      }));
  return (
    <>
      {unavailable && !outerNoticeOwnsUnavailable ? (
        <SidebarHostOfflineNotice
          serverId={host.serverId}
          hostLabel={singleSelectedHost ? undefined : host.label}
          hasCachedRows={false}
        />
      ) : null}
      <SidebarStatusNoWorkspacesBranch
        hosts={hosts}
        index={index + 1}
        hasUnavailableHost={hasUnavailableHost || unavailable}
        hasPendingHost={hasPendingHost || (status !== "online" && !unavailable)}
        isInitialLoad={isInitialLoad}
        hasActiveRowFilter={hasActiveRowFilter}
        offlineHostId={offlineHostId}
        singleSelectedHost={singleSelectedHost}
        onViewProjects={onViewProjects}
      />
    </>
  );
}

function SidebarStatusNoWorkspacesContent({ onViewProjects }: { onViewProjects: () => void }) {
  const { t } = useTranslation();
  return (
    <View style={styles.container} testID="sidebar-status-no-workspaces">
      <Text style={styles.title}>{t("common.emptyCause.noWorkspaces.title")}</Text>
      <Text style={styles.description}>{t("common.emptyCause.noWorkspaces.detail")}</Text>
      <Button variant="outline" size="sm" onPress={onViewProjects}>
        {t("common.emptyCause.noWorkspaces.action")}
      </Button>
    </View>
  );
}

function SidebarAllHostZeroRowsBranch({
  hosts,
  index,
  hasUnavailableHost,
  hasPendingHost,
  isInitialLoad,
  onAddProject,
}: {
  hosts: readonly { serverId: string; label: string; connections: readonly { id: string }[] }[];
  index: number;
  hasUnavailableHost: boolean;
  hasPendingHost: boolean;
  isInitialLoad: boolean;
  onAddProject?: (preferredHostId?: string) => void;
}) {
  const host = hosts[index];
  if (!host) {
    if (hasUnavailableHost) return null;
    if (isInitialLoad || hasPendingHost) return <SidebarAgentListSkeleton />;
    return (
      <SidebarProjectEmptyState
        hostFilters={[]}
        connectionStatuses={NO_CONNECTION_STATUSES}
        selectedHostStatus={null}
        onAddProject={onAddProject}
      />
    );
  }
  return (
    <SidebarAllHostZeroRowsHost
      key={host.serverId}
      host={host}
      hosts={hosts}
      index={index}
      hasUnavailableHost={hasUnavailableHost}
      hasPendingHost={hasPendingHost}
      isInitialLoad={isInitialLoad}
      onAddProject={onAddProject}
    />
  );
}

function SidebarAllHostZeroRowsHost({
  host,
  hosts,
  index,
  hasUnavailableHost,
  hasPendingHost,
  isInitialLoad,
  onAddProject,
}: {
  host: { serverId: string; label: string; connections: readonly { id: string }[] };
  hosts: readonly { serverId: string; label: string; connections: readonly { id: string }[] }[];
  index: number;
  hasUnavailableHost: boolean;
  hasPendingHost: boolean;
  isInitialLoad: boolean;
  onAddProject?: (preferredHostId?: string) => void;
}) {
  const snapshot = useHostRuntimeSnapshot(host.serverId);
  const retrying = useHostRuntimeIsRetryingConnection(host.serverId);
  const status = snapshot?.connectionStatus ?? "connecting";
  const unavailable = isZeroRowsHostUnavailable({
    status,
    connectionEpoch: snapshot?.connectionEpoch ?? 0,
    retrying,
    connectionIds: host.connections.map((connection) => connection.id),
    probes: snapshot?.probeByConnectionId ?? null,
  });
  return (
    <>
      {unavailable ? (
        <SidebarHostOfflineNotice
          serverId={host.serverId}
          hostLabel={host.label.trim() || host.serverId}
          hasCachedRows={false}
        />
      ) : null}
      <SidebarAllHostZeroRowsBranch
        hosts={hosts}
        index={index + 1}
        hasUnavailableHost={hasUnavailableHost || unavailable}
        hasPendingHost={hasPendingHost || (status !== "online" && !unavailable)}
        isInitialLoad={isInitialLoad}
        onAddProject={onAddProject}
      />
    </>
  );
}

/** Own one host's notice subscription so unrelated hosts cannot mask its status change. */
export function SidebarAllHostOfflineNotice({
  serverId,
  hostLabel,
  hasCachedRows,
}: {
  serverId: string;
  hostLabel: string;
  hasCachedRows: boolean;
}) {
  const snapshot = useHostRuntimeSnapshot(serverId);
  const retrying = useHostRuntimeIsRetryingConnection(serverId);
  if (
    !isSidebarHostUnavailable({
      status: snapshot?.connectionStatus ?? "connecting",
      connectionEpoch: snapshot?.connectionEpoch ?? 0,
      retrying,
    })
  ) {
    return null;
  }
  return (
    <SidebarHostOfflineNotice
      serverId={serverId}
      hostLabel={hostLabel.trim() || serverId}
      hasCachedRows={hasCachedRows}
    />
  );
}

export function SidebarHostOfflineNotice({
  serverId,
  hasCachedRows,
  hostLabel,
}: {
  serverId: string;
  hasCachedRows: boolean;
  hostLabel?: string;
}) {
  const { t } = useTranslation();
  const retrying = useHostRuntimeIsRetryingConnection(serverId);
  const [retryFailed, setRetryFailed] = useState(false);
  const retry = useCallback(async () => {
    if (getHostRuntimeStore().isRetryingConnection(serverId)) return;
    setRetryFailed(false);
    try {
      await getHostRuntimeStore().retryConnectionNow(serverId);
    } catch {
      setRetryFailed(true);
    }
  }, [serverId]);

  return (
    <View style={styles.container} testID="sidebar-host-offline">
      <Text style={styles.title}>
        {hostLabel
          ? t("workspace.route.hostOffline", { hostName: hostLabel })
          : t("common.emptyCause.hostOffline.title")}
      </Text>
      {!hasCachedRows ? (
        <Text style={styles.description}>{t("common.emptyCause.hostOffline.detail")}</Text>
      ) : null}
      {retryFailed ? (
        <Text style={styles.description}>{t("common.errors.daemonUnavailable")}</Text>
      ) : null}
      <Button
        variant="outline"
        size="sm"
        onPress={retry}
        loading={retrying}
        accessibilityLabel={
          hostLabel
            ? `${retrying ? t("common.actions.retrying") : t("common.actions.retry")}: ${hostLabel}`
            : undefined
        }
      >
        {retrying ? t("common.actions.retrying") : t("common.actions.retry")}
      </Button>
    </View>
  );
}

/**
 * The sidebar's zero-row presentations: first load, filter-empty, and loaded empty.
 *
 * Both are bodies, not screens: a list mode renders one where its groups would go, inside its own
 * scroll and below the section header it already owns. The header carries the display menu's
 * trigger, and an empty state that replaces the list rather than its body takes the header with
 * it — which is how filtering the last row away used to close the menu you were filtering from.
 *
 * A filter that removed every row differs from a list still loading or one never created.
 */
export function SidebarFilterEmptyState() {
  const { t } = useTranslation();
  const { setSearchQuery } = useSidebarModel();
  const clearLabelFilter = useSidebarViewStore((state) => state.clearLabelFilter);
  const clearProjectFilters = useSidebarViewStore((state) => state.clearProjectFilters);
  // Clears every filter that can empty the list, not just the one that did. The block names no
  // filter, so a Clear that undid only one of two active filters would leave it on screen looking
  // like it had failed.
  const clearFilters = useCallback(() => {
    setSearchQuery("");
    clearLabelFilter();
    clearProjectFilters();
  }, [clearLabelFilter, clearProjectFilters, setSearchQuery]);

  return (
    <View style={styles.container} testID="sidebar-filter-empty-state">
      <Text style={styles.title}>{t("common.emptyCause.noSearchMatches.title")}</Text>
      <Text style={styles.description}>{t("common.emptyCause.noSearchMatches.detail")}</Text>
      <Button variant="ghost" size="sm" onPress={clearFilters}>
        {t("common.emptyCause.noSearchMatches.action")}
      </Button>
    </View>
  );
}

export function SidebarProjectZeroRowsState({
  isInitialLoad = false,
  onAddProject,
}: {
  isInitialLoad?: boolean;
  onAddProject?: (preferredHostId?: string) => void;
}) {
  const { t } = useTranslation();
  const hostFilters = useSidebarViewStore((state) => state.hostFilters);
  const selectedHostId = hostFilters.length === 1 ? hostFilters[0]! : null;
  const hosts = useHosts();
  const selectedHost = hosts.find((host) => host.serverId === selectedHostId);
  const selectedHostConnectionIds =
    selectedHost?.connections.map((connection) => connection.id) ?? [];
  const connectionStatuses = useHostRuntimeConnectionStatuses(hostFilters);
  // This single-host status comes directly from that host's snapshot. The aggregate map can lag
  // during the initial client handoff, after a workspace response has already hydrated the list.
  const selectedHostConnectionStatus = useHostRuntimeConnectionStatus(selectedHostId ?? "");
  const selectedHostIsRetrying = useHostRuntimeIsRetryingConnection(selectedHostId ?? "");
  const selectedHostSnapshot = useHostRuntimeSnapshot(selectedHostId ?? "");
  const selectedHostStatus = selectedHostId ? selectedHostConnectionStatus : null;
  const selectedHostIsUnavailable =
    selectedHostStatus !== null &&
    isZeroRowsHostUnavailable({
      status: selectedHostStatus,
      connectionEpoch: selectedHostSnapshot?.connectionEpoch ?? 0,
      retrying: selectedHostIsRetrying,
      connectionIds: selectedHostConnectionIds,
      probes: selectedHostSnapshot?.probeByConnectionId ?? null,
    });

  if (selectedHostId && selectedHostIsUnavailable) {
    return (
      <SidebarHostOfflineNotice
        key={selectedHostId}
        serverId={selectedHostId}
        hasCachedRows={false}
      />
    );
  }

  // The first workspace snapshot decides whether the selected host is empty. A connecting host
  // is still loading; offline and error states remain available instead of trapping a skeleton.
  if (
    selectedHostId &&
    isInitialLoad &&
    (selectedHostStatus === "online" || selectedHostStatus === "connecting")
  ) {
    return (
      <View
        style={styles.loadingContainer}
        testID="sidebar-project-loading-state"
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel={t("common.states.loading")}
      >
        <Text style={styles.loadingLabel}>{t("common.states.loading")}</Text>
      </View>
    );
  }

  return (
    <SidebarProjectEmptyState
      hostFilters={hostFilters}
      connectionStatuses={connectionStatuses}
      selectedHostStatus={selectedHostStatus}
      onAddProject={onAddProject}
    />
  );
}

function SidebarProjectEmptyState({
  hostFilters,
  connectionStatuses,
  selectedHostStatus,
  onAddProject,
}: {
  hostFilters: readonly string[];
  connectionStatuses: ReadonlyMap<string, HostRuntimeConnectionStatus>;
  selectedHostStatus: HostRuntimeConnectionStatus | null;
  onAddProject?: (preferredHostId?: string) => void;
}) {
  const { t } = useTranslation();
  const plugins = useInstalledPlugins();
  const pathname = usePathname();
  const selectedHostId = hostFilters.length === 1 ? hostFilters[0]! : null;
  const onlineFilteredHostIds = useMemo(
    () =>
      new Set(
        hostFilters.filter((serverId) =>
          serverId === selectedHostId
            ? selectedHostStatus === "online"
            : connectionStatuses.get(serverId) === "online",
        ),
      ),
    [connectionStatuses, hostFilters, selectedHostId, selectedHostStatus],
  );
  const selectedHostIsUnavailable = selectedHostId !== null && selectedHostStatus !== "online";
  const selectedHostIsConnecting = selectedHostStatus === "connecting";
  let emptyStateTitleKey = "common.emptyCause.noFactories.title";
  if (selectedHostIsConnecting) {
    emptyStateTitleKey = "common.connectionStatus.connecting";
  } else if (selectedHostIsUnavailable) {
    emptyStateTitleKey = "common.errors.daemonUnavailable";
  }
  // The Factory host this empty sidebar can start on: the current host first,
  // restricted to the filtered, online hosts when the sidebar is filtered.
  const factoryHostId = useMemo(() => {
    const currentHostId = hostIdFromPathname(pathname);
    const candidates = plugins
      .filter((plugin) => plugin.id === FACTORY_PLUGIN_ID)
      .map((plugin) => plugin.serverId)
      .filter((serverId) => hostFilters.length === 0 || onlineFilteredHostIds.has(serverId));
    if (currentHostId && candidates.includes(currentHostId)) return currentHostId;
    return candidates[0] ?? null;
  }, [hostFilters.length, onlineFilteredHostIds, pathname, plugins]);
  const openNewFactory = useCallback(() => {
    if (!factoryHostId) {
      if (!selectedHostIsUnavailable) {
        onAddProject?.(selectedHostId ?? undefined);
      }
      return;
    }
    router.push(buildRunModeChatRoute(factoryHostId, "factory") as Href);
  }, [factoryHostId, onAddProject, selectedHostId, selectedHostIsUnavailable]);
  let emptyStateBody: React.ReactNode = null;
  if (!selectedHostIsUnavailable) {
    emptyStateBody = (
      <>
        <Text style={styles.description}>{t("common.emptyCause.noFactories.detail")}</Text>
        <Button variant="default" size="sm" onPress={openNewFactory}>
          {factoryHostId
            ? t("common.emptyCause.noFactories.action")
            : t("sidebar.actions.addProject")}
        </Button>
      </>
    );
  }

  return (
    <View style={styles.container} testID="sidebar-project-empty-state">
      <Text style={styles.title}>{t(emptyStateTitleKey)}</Text>
      {emptyStateBody}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  loadingContainer: {
    marginHorizontal: theme.spacing[2],
    marginTop: theme.spacing[4],
    paddingHorizontal: theme.spacing[2],
  },
  loadingLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  container: {
    alignItems: "flex-start",
    gap: theme.spacing[2],
    marginHorizontal: theme.spacing[2],
    marginTop: theme.spacing[4],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[2],
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  description: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
