import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { useIsFocused } from "@react-navigation/native";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useMutation } from "@tanstack/react-query";
import type { PluginListItem, PluginLogEntry } from "@openkals/protocol/messages";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { CauseEmpty } from "@/components/cause-empty";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { StatusBadge } from "@/components/ui/status-badge";
import { Switch } from "@/components/ui/switch";
import { useFetchQuery } from "@/data/query";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useActivityTime } from "@/hooks/use-compact-time-ago";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected, useHosts } from "@/runtime/host-runtime";
import { SettingsSection } from "@/screens/settings/settings-section";
import {
  acceptReloadGuard,
  parseReloadGuard,
  readFactoryReloadBlock,
  type ReloadBlocker,
} from "@/screens/settings/plugin-reload-guard";
import { PluginReloadSheet } from "@/screens/settings/plugin-reload-sheet";
import { displayedPluginSource, pluginLoadedText } from "@/screens/settings/plugin-source";
import { formatAbsoluteTimestamp } from "@/utils/time";
import {
  resolvePluginPageState,
  type PluginPageState,
} from "@/screens/settings/plugins-page-state";
import { pluginRegistry, useInstalledPlugins } from "@/plugins/registry";
import { settingsStyles } from "@/styles/settings";
import { confirmDialog } from "@/utils/confirm-dialog";
import { getIsElectron } from "@/constants/platform";

const FIRST_PARTY_FACTORY_PLUGIN_ID = "software-factory";

function isFirstPartyFactoryPlugin(id: string): boolean {
  return getIsElectron() && id === FIRST_PARTY_FACTORY_PLUGIN_ID;
}

function pluginTrustCopyKeys(): { title: string; description: string } {
  if (getIsElectron()) {
    return {
      title: "settings.plugins.firstPartyTitle",
      description: "settings.plugins.firstPartyDescription",
    };
  }
  return {
    title: "settings.plugins.trustedTitle",
    description: "settings.plugins.trustedDescription",
  };
}

const pluginQueryKey = (serverId: string) => ["plugins", serverId] as const;
type PluginRowAction = "reload" | "enable" | "disable" | "remove";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function pluginRowAction(action: string | undefined): PluginRowAction | undefined {
  if (action === "reload" || action === "enable" || action === "disable" || action === "remove") {
    return action;
  }
  return undefined;
}

function PluginReloadAction({
  plugin,
  firstParty,
  pending,
  pendingAction,
  onAction,
}: {
  plugin: PluginListItem;
  firstParty: boolean;
  pending: boolean;
  pendingAction?: PluginRowAction;
  onAction(action: PluginRowAction, plugin: PluginListItem): void;
}) {
  const { t } = useTranslation();
  const reasonId = useId();
  const reason = !firstParty && !plugin.enabled ? t("settings.plugins.reloadDisabledReason") : null;
  const reload = useCallback(() => onAction("reload", plugin), [onAction, plugin]);

  return (
    <View style={styles.reloadAction}>
      <Button
        variant="outline"
        size="sm"
        onPress={reload}
        disabled={pending || !plugin.enabled}
        accessibilityHint={reason ?? undefined}
        aria-describedby={reason ? reasonId : undefined}
      >
        {pendingAction === "reload"
          ? t("settings.plugins.actions.reloading")
          : t("settings.plugins.actions.reload")}
      </Button>
      {reason ? (
        <Text nativeID={reasonId} style={styles.reloadReason}>
          {reason}
        </Text>
      ) : null}
    </View>
  );
}

function PluginLoadAttemptTime({ loadedAt }: { loadedAt: string | undefined }) {
  const validTime = pluginLoadedText(loadedAt);
  const date = validTime ? new Date(validTime) : null;
  const relative = useActivityTime(date);
  const { t } = useTranslation();

  return (
    <View style={styles.loadAttempt}>
      <Text style={settingsStyles.rowHint}>{t("settings.plugins.source.loadAttempt")}</Text>
      <Text style={settingsStyles.rowHint}>{relative}</Text>
      {date ? (
        <Text style={[settingsStyles.rowHint, styles.loadAbsolute]} testID="plugin-load-absolute">
          {formatAbsoluteTimestamp(date)}
        </Text>
      ) : null}
    </View>
  );
}

function PluginRow({
  plugin,
  serverId,
  clientError,
  pending,
  pendingAction,
  onAction,
  onOpenLogs,
  supportsLogs,
  firstParty,
}: {
  plugin: PluginListItem;
  serverId: string;
  clientError?: string;
  pending: boolean;
  pendingAction?: PluginRowAction;
  onAction(action: PluginRowAction, plugin: PluginListItem): void;
  onOpenLogs(pluginId: string): void;
  supportsLogs: boolean;
  firstParty: boolean;
}) {
  const { t } = useTranslation();
  const toggle = useCallback(
    () => onAction(plugin.enabled ? "disable" : "enable", plugin),
    [onAction, plugin],
  );
  const remove = useCallback(() => onAction("remove", plugin), [onAction, plugin]);
  const openLogs = useCallback(() => onOpenLogs(plugin.id), [onOpenLogs, plugin.id]);
  const status = clientError ? "failed" : plugin.status;
  let badgeVariant: "success" | "error" | "muted" = "muted";
  if (status === "running") badgeVariant = "success";
  else if (status === "failed") badgeVariant = "error";
  const statusLabel = t(`settings.plugins.status.${status}`);
  const sourceKind = displayedPluginSource({ path: plugin.path, source: plugin.source });
  const sourceLabel = t(`settings.plugins.source.${sourceKind}`);
  let toggleLabel = t(
    plugin.enabled ? "settings.plugins.actions.disable" : "settings.plugins.actions.enable",
  );
  if (pendingAction === "enable") toggleLabel = t("settings.plugins.actions.enabling");
  else if (pendingAction === "disable") toggleLabel = t("settings.plugins.actions.disabling");
  return (
    <View style={styles.pluginRow} accessibilityLabel={`${plugin.id} ${statusLabel}`}>
      <View style={settingsStyles.rowContent}>
        <View style={styles.pluginTitle}>
          <Text style={settingsStyles.rowTitle}>{plugin.id}</Text>
          <StatusBadge label={statusLabel} variant={badgeVariant} />
          <StatusBadge label={sourceLabel} variant="muted" />
        </View>
        <Text style={settingsStyles.rowHint} numberOfLines={1} selectable>
          {plugin.path}
        </Text>
        <Text style={settingsStyles.rowHint}>
          {plugin.version
            ? t("settings.plugins.source.version", { version: plugin.version })
            : t("settings.plugins.source.versionNotReported")}
        </Text>
        <Text style={settingsStyles.rowHint}>
          {plugin.revision
            ? t("settings.plugins.source.revision", { revision: plugin.revision })
            : t("settings.plugins.source.revisionNotReported")}
        </Text>
        <PluginLoadAttemptTime
          key={`${serverId}/${plugin.id}/${plugin.loadedAt ?? ""}`}
          loadedAt={plugin.loadedAt}
        />
        {clientError || plugin.error ? (
          <Text style={styles.error}>{clientError ?? plugin.error}</Text>
        ) : null}
      </View>
      <View style={styles.actions}>
        {supportsLogs ? (
          <Button variant="outline" size="sm" onPress={openLogs} disabled={pending}>
            {t("settings.plugins.logs.action")}
          </Button>
        ) : null}
        <PluginReloadAction
          plugin={plugin}
          firstParty={firstParty}
          pending={pending}
          pendingAction={pendingAction}
          onAction={onAction}
        />
        {firstParty ? null : (
          <Button variant="outline" size="sm" onPress={toggle} disabled={pending}>
            {toggleLabel}
          </Button>
        )}
        {firstParty ? null : (
          <Button variant="outline" size="sm" onPress={remove} disabled={pending}>
            {pendingAction === "remove"
              ? t("settings.plugins.actions.removing")
              : t("settings.plugins.actions.remove")}
          </Button>
        )}
      </View>
    </View>
  );
}

function PluginLogsSheet({
  client,
  pluginId,
  serverId,
  onClose,
}: {
  client: NonNullable<ReturnType<typeof useHostRuntimeClient>>;
  pluginId: string;
  serverId: string;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const logs = useFetchQuery({
    queryKey: ["plugin-logs", serverId, pluginId],
    queryFn: () => client.getPluginLogs(pluginId),
    dataShape: "list",
    staleTimeMs: 0,
  });
  const refresh = useCallback(() => {
    void logs.refetch();
  }, [logs]);
  const header = useMemo<SheetHeader>(
    () => ({
      title: t("settings.plugins.logs.title", { id: pluginId }),
      actions: (
        <Button variant="outline" size="sm" onPress={refresh} disabled={logs.isFetching}>
          {logs.isFetching
            ? t("settings.plugins.logs.refreshing")
            : t("settings.plugins.logs.refresh")}
        </Button>
      ),
    }),
    [logs.isFetching, pluginId, refresh, t],
  );

  let content = <Text style={styles.logsState}>{t("settings.plugins.logs.loading")}</Text>;
  if (logs.isError) {
    content = (
      <Alert
        variant="error"
        title={t("settings.plugins.logs.errorTitle")}
        description={errorMessage(logs.error)}
      >
        <Button variant="outline" size="sm" onPress={refresh}>
          {t("settings.plugins.logs.refresh")}
        </Button>
      </Alert>
    );
  } else if (!logs.isLoading) {
    content = logs.data?.length ? (
      <View style={styles.logList}>
        {logs.data.map((entry: PluginLogEntry) => (
          <View key={entry.sequence} style={styles.logEntry}>
            <Text style={entry.stream === "stderr" ? styles.logStderr : styles.logStdout}>
              {entry.timestamp} {entry.stream}
            </Text>
            <Text style={styles.logMessage}>{entry.message}</Text>
          </View>
        ))}
      </View>
    ) : (
      <Text style={styles.logsState}>{t("settings.plugins.logs.empty")}</Text>
    );
  }

  return (
    <AdaptiveModalSheet header={header} visible onClose={onClose} testID="plugin-logs-sheet">
      {content}
    </AdaptiveModalSheet>
  );
}

async function runPluginRowAction(input: {
  name: PluginRowAction;
  plugin: PluginListItem;
  client: NonNullable<ReturnType<typeof useHostRuntimeClient>>;
  hostName: string;
  hostId: string;
  reloadEpoch: number;
  isCurrent: () => boolean;
  t: (key: string, values?: Record<string, string>) => string;
  setReloadBlock: Dispatch<SetStateAction<ReloadBlockState>>;
}): Promise<string | null> {
  const { name, plugin, client, hostName, t, setReloadBlock } = input;
  if (name === "remove") {
    const confirmed = await confirmDialog({
      title: t("settings.plugins.removeConfirmTitle", { id: plugin.id }),
      message: [
        t("settings.plugins.removeConfirmHost", { host: hostName }),
        t("settings.plugins.removeConfirmEstimate"),
        t("settings.plugins.removeConfirmMessage"),
        t("settings.plugins.removeConfirmCancel"),
      ].join("\n"),
      confirmLabel: t("settings.plugins.actions.remove"),
      destructive: true,
    });
    if (!confirmed) return t("settings.plugins.feedback.kept", { id: plugin.id });
    await client.removePlugin(plugin.id);
  } else if (name === "reload") {
    const blocked = await readFactoryReloadBlock(plugin.id, () =>
      client.invokePluginRpc(plugin.id, "plugin.reload.guard", {}),
    );
    if (!input.isCurrent()) return null;
    if (blocked) {
      setReloadBlock({
        hostId: input.hostId,
        epoch: input.reloadEpoch,
        pluginId: plugin.id,
        blockers: blocked.blockers,
        message: blocked.message,
        ready: false,
        error: null,
      });
      return null;
    }
    try {
      await client.reloadPlugin(plugin.id);
    } catch (error) {
      if (!input.isCurrent()) return null;
      throw error;
    }
    if (!input.isCurrent()) return null;
  } else {
    await client[`${name}Plugin`](plugin.id);
  }
  return t(`settings.plugins.feedback.${name}`, { id: plugin.id });
}

function beginPluginInstall(input: {
  client: NonNullable<ReturnType<typeof useHostRuntimeClient>> | null;
  directory: string;
  pluginId: string;
  setFeedback: (value: null) => void;
  mutation: { mutate: (operation: { action: string; run: () => Promise<string | null> }) => void };
  setDirectory: (value: string) => void;
  setPluginId: (value: string) => void;
  setDirectoryResetKey: (update: (key: number) => number) => void;
  setPluginIdResetKey: (update: (key: number) => number) => void;
  t: (key: string, values?: Record<string, string>) => string;
}): void {
  const path = input.directory.trim();
  if (!input.client || !path) return;
  input.setFeedback(null);
  const client = input.client;
  input.mutation.mutate({
    action: "install",
    run: () =>
      installDirectoryPlugin({
        client,
        path,
        pluginId: input.pluginId,
        setDirectory: input.setDirectory,
        setPluginId: input.setPluginId,
        setDirectoryResetKey: input.setDirectoryResetKey,
        setPluginIdResetKey: input.setPluginIdResetKey,
        t: input.t,
      }),
  });
}

async function installDirectoryPlugin(input: {
  client: NonNullable<ReturnType<typeof useHostRuntimeClient>>;
  path: string;
  pluginId: string;
  setDirectory: (value: string) => void;
  setPluginId: (value: string) => void;
  setDirectoryResetKey: (update: (key: number) => number) => void;
  setPluginIdResetKey: (update: (key: number) => number) => void;
  t: (key: string, values?: Record<string, string>) => string;
}): Promise<string> {
  const installed = await input.client.installDirectoryPlugin(
    input.path,
    input.pluginId.trim() || undefined,
  );
  input.setDirectory("");
  input.setPluginId("");
  input.setDirectoryResetKey((key) => key + 1);
  input.setPluginIdResetKey((key) => key + 1);
  return input.t("settings.plugins.feedback.installed", { id: installed.id });
}

function pluginGlobalAction(enabled: boolean): "global-enable" | "global-disable" {
  if (enabled) return "global-enable";
  return "global-disable";
}

function prefillDirectoryPluginId(input: {
  client: ReturnType<typeof useHostRuntimeClient>;
  directory: string;
  pluginId: string;
  setPluginId: (value: string) => void;
  setPluginIdResetKey: (update: (key: number) => number) => void;
}): void {
  const path = input.directory.trim();
  if (!input.client || !path || input.pluginId.trim()) return;
  const client = input.client;
  void client
    .inspectDirectoryPlugin(path)
    .then(({ id }) => {
      input.setPluginId(id);
      input.setPluginIdResetKey((key) => key + 1);
      return undefined;
    })
    .catch(() => undefined);
}

function queuePluginRowAction(input: {
  name: PluginRowAction;
  plugin: PluginListItem;
  client: ReturnType<typeof useHostRuntimeClient>;
  hostName: string;
  hostId: string;
  getReloadEpoch: () => number;
  isReloadRequestCurrent: (
    hostId: string,
    epoch: number,
    client: ReturnType<typeof useHostRuntimeClient>,
  ) => boolean;
  t: (key: string, values?: Record<string, string>) => string;
  setReloadBlock: Dispatch<SetStateAction<ReloadBlockState>>;
  setFeedback: (value: { kind: "success" | "error"; message: string } | null) => void;
  mutation: {
    mutate: (operation: {
      action: string;
      pluginId?: string;
      run: () => Promise<string | null>;
    }) => void;
  };
}): void {
  if (!input.client) return;
  const client = input.client;
  const reloadEpoch = input.getReloadEpoch();
  input.setFeedback(null);
  input.mutation.mutate({
    action: input.name,
    pluginId: input.plugin.id,
    run: () =>
      runPluginRowAction({
        name: input.name,
        plugin: input.plugin,
        client,
        hostName: input.hostName,
        hostId: input.hostId,
        reloadEpoch,
        isCurrent: () => input.isReloadRequestCurrent(input.hostId, reloadEpoch, client),
        t: input.t,
        setReloadBlock: input.setReloadBlock,
      }),
  });
}

async function setPluginsEnabled(input: {
  enabled: boolean;
  patchConfig: (patch: { pluginsEnabled: boolean }) => Promise<unknown>;
  t: (key: string) => string;
}): Promise<string> {
  await input.patchConfig({ pluginsEnabled: input.enabled });
  if (input.enabled) return input.t("settings.plugins.feedback.globalEnabled");
  return input.t("settings.plugins.feedback.globalDisabled");
}

type ReloadBlockState = {
  hostId: string;
  epoch: number;
  pluginId: string;
  blockers: ReloadBlocker[];
  message: string | null;
  ready: boolean;
  error: string | null;
} | null;

async function recheckPluginReload(input: {
  client: NonNullable<ReturnType<typeof useHostRuntimeClient>> | null;
  reloadBlock: ReloadBlockState;
  isCurrent: () => boolean;
  currentHostId: () => string;
  setReloadBlock: Dispatch<SetStateAction<ReloadBlockState>>;
}): Promise<void> {
  if (!input.client || !input.reloadBlock || !input.isCurrent()) return;
  try {
    const parsed = parseReloadGuard(
      await input.client.invokePluginRpc(input.reloadBlock.pluginId, "plugin.reload.guard", {}),
    );
    if (!input.isCurrent()) return;
    const accepted = parsed
      ? acceptReloadGuard(input.reloadBlock.hostId, input.currentHostId(), parsed)
      : null;
    if (!accepted) {
      input.setReloadBlock((current) => (current === input.reloadBlock ? null : current));
      return;
    }
    input.setReloadBlock((current) =>
      current && current === input.reloadBlock
        ? {
            ...current,
            blockers: accepted.ok ? [] : accepted.blockers,
            message: accepted.ok ? null : accepted.message,
            ready: accepted.ok,
            error: null,
          }
        : current,
    );
  } catch (error) {
    if (!input.isCurrent()) return;
    input.setReloadBlock((current) =>
      current && current === input.reloadBlock
        ? { ...current, error: errorMessage(error) }
        : current,
    );
  }
}

async function confirmPluginReload(input: {
  client: NonNullable<ReturnType<typeof useHostRuntimeClient>> | null;
  reloadBlock: ReloadBlockState;
  isCurrent: () => boolean;
  setReloadBlock: Dispatch<SetStateAction<ReloadBlockState>>;
  setFeedback: (value: { kind: "success" | "error"; message: string }) => void;
  refresh: () => Promise<void>;
  t: (key: string, values?: Record<string, string>) => string;
}): Promise<void> {
  if (!input.client || !input.reloadBlock?.ready || !input.isCurrent()) return;
  try {
    await input.client.reloadPlugin(input.reloadBlock.pluginId);
    if (!input.isCurrent()) return;
    input.setReloadBlock((current) => (current === input.reloadBlock ? null : current));
    input.setFeedback({
      kind: "success",
      message: input.t("settings.plugins.feedback.reload", { id: input.reloadBlock.pluginId }),
    });
    await input.refresh();
  } catch (error) {
    if (!input.isCurrent()) return;
    input.setReloadBlock((current) =>
      current && current === input.reloadBlock
        ? { ...current, error: errorMessage(error) }
        : current,
    );
  }
}

function pluginCatalogContent(input: {
  pageState: PluginPageState;
  error: unknown;
  plugins: PluginListItem[] | undefined;
  serverId: string;
  pendingPluginId: string | undefined;
  pendingAction: PluginRowAction | undefined;
  pending: boolean;
  onAction: (name: PluginRowAction, plugin: PluginListItem) => void;
  onOpenLogs: (pluginId: string) => void;
  supportsLogs: boolean;
  onRetry: () => void;
  t: (key: string, values?: Record<string, string>) => string;
}) {
  if (input.pageState === "error") {
    return (
      <Alert
        variant="error"
        title={input.t("settings.plugins.states.errorTitle")}
        description={errorMessage(input.error)}
      >
        <Button variant="outline" size="sm" onPress={input.onRetry}>
          {input.t("settings.plugins.states.retry")}
        </Button>
      </Alert>
    );
  }
  if (input.pageState === "loading") {
    return <Alert title={input.t("settings.plugins.states.loading")} />;
  }
  return (
    <View style={settingsStyles.card}>
      {input.plugins?.length ? (
        input.plugins.map((plugin) => (
          <PluginRow
            key={plugin.id}
            plugin={plugin}
            serverId={input.serverId}
            clientError={pluginRegistry.getEvaluationError(input.serverId, plugin.id)}
            pending={input.pending}
            pendingAction={input.pendingPluginId === plugin.id ? input.pendingAction : undefined}
            onAction={input.onAction}
            onOpenLogs={input.onOpenLogs}
            supportsLogs={input.supportsLogs}
            firstParty={isFirstPartyFactoryPlugin(plugin.id)}
          />
        ))
      ) : (
        <View style={styles.empty}>
          <Text style={settingsStyles.rowHint}>{input.t("settings.plugins.states.empty")}</Text>
        </View>
      )}
    </View>
  );
}

export function HostPluginsPage({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const isFocused = useIsFocused();
  const hosts = useHosts();
  const hostName = hosts.find((host) => host.serverId === serverId)?.label ?? serverId;
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeature(serverId, "pluginManagement");
  // COMPAT(pluginLogs): added in v0.4.0, remove gate after 2027-08-16.
  const logsSupported = useHostFeature(serverId, "pluginLogs");
  const { config, patchConfig } = useDaemonConfig(serverId);
  const refreshQueue = useRef(Promise.resolve());
  useInstalledPlugins();
  const queryKey = useMemo(() => pluginQueryKey(serverId), [serverId]);
  const [directory, setDirectory] = useState("");
  const [pluginId, setPluginId] = useState("");
  const [directoryResetKey, setDirectoryResetKey] = useState(0);
  const [pluginIdResetKey, setPluginIdResetKey] = useState(0);
  const [logsPluginId, setLogsPluginId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "success" | "error"; message: string } | null>(
    null,
  );
  const [reloadBlock, setReloadBlock] = useState<ReloadBlockState>(null);
  const serverIdRef = useRef(serverId);
  serverIdRef.current = serverId;
  const reloadEpochRef = useRef(0);
  const getReloadEpoch = useCallback(() => reloadEpochRef.current, []);
  const reloadScopeRef = useRef({ hostId: serverId, client, isFocused });
  reloadScopeRef.current = { hostId: serverId, client, isFocused };
  useEffect(() => {
    reloadEpochRef.current += 1;
    setReloadBlock(null);
    return () => {
      reloadEpochRef.current += 1;
    };
  }, [serverId, client, isFocused]);
  const isReloadRequestCurrent = useCallback(
    (hostId: string, epoch: number, requestClient: ReturnType<typeof useHostRuntimeClient>) => {
      const scope = reloadScopeRef.current;
      return (
        scope.isFocused &&
        scope.hostId === hostId &&
        scope.client === requestClient &&
        reloadEpochRef.current === epoch
      );
    },
    [],
  );
  const plugins = useFetchQuery({
    queryKey,
    queryFn: async () => {
      if (!client) throw new Error("Plugin host is offline");
      return client.listPlugins();
    },
    enabled: Boolean(client && connected && supported),
    dataShape: "list",
    staleTimeMs: 1_000,
  });
  const refetchPlugins = plugins.refetch;
  const refresh = useCallback(async () => {
    if (!client) return;
    const refetch = async () => {
      await refetchPlugins();
    };
    refreshQueue.current = refreshQueue.current.then(refetch, refetch);
    await refreshQueue.current;
  }, [client, refetchPlugins]);
  useEffect(() => {
    if (!client) return;
    return client.on("status", (message) => {
      if (message.payload.status === "plugin_catalog_changed") void refresh();
    });
  }, [client, refresh]);
  const mutation = useMutation({
    mutationFn: async (operation: {
      action: string;
      pluginId?: string;
      run: () => Promise<string | null>;
    }) => operation.run(),
    onSuccess: async (message) => {
      if (message) {
        setFeedback({ kind: "success", message });
        await refresh();
      }
    },
    onError: (error) => setFeedback({ kind: "error", message: errorMessage(error) }),
  });
  const pageState = resolvePluginPageState({
    connected,
    supported,
    loading: plugins.isLoading,
    error: plugins.isError,
    pluginCount: plugins.data?.length ?? 0,
  });
  const retry = useCallback(() => {
    void refetchPlugins();
  }, [refetchPlugins]);
  const closeLogs = useCallback(() => setLogsPluginId(null), []);
  const closeReloadBlock = useCallback(() => {
    reloadEpochRef.current += 1;
    setReloadBlock(null);
  }, []);
  const checkReloadBlock = useCallback(
    () =>
      recheckPluginReload({
        client,
        reloadBlock,
        isCurrent: () =>
          Boolean(
            reloadBlock && isReloadRequestCurrent(reloadBlock.hostId, reloadBlock.epoch, client),
          ),
        currentHostId: () => serverIdRef.current,
        setReloadBlock,
      }),
    [client, isReloadRequestCurrent, reloadBlock],
  );
  const confirmReload = useCallback(
    () =>
      confirmPluginReload({
        client,
        reloadBlock,
        isCurrent: () =>
          Boolean(
            reloadBlock && isReloadRequestCurrent(reloadBlock.hostId, reloadBlock.epoch, client),
          ),
        setReloadBlock,
        setFeedback,
        refresh,
        t,
      }),
    [client, isReloadRequestCurrent, refresh, reloadBlock, t],
  );

  if (pageState === "offline") {
    return (
      <CauseEmpty
        title={t("common.emptyCause.hostOffline.title")}
        detail={t("common.emptyCause.hostOffline.detail")}
        actionLabel={t("common.emptyCause.hostOffline.action")}
        onAction={retry}
        testID="plugins-host-offline"
      />
    );
  }
  if (pageState === "unsupported") {
    return <Alert variant="warning" title={t("settings.plugins.states.updateTitle")} />;
  }

  return (
    <PluginSettingsForm
      serverId={serverId}
      client={client}
      hostName={hostName}
      configEnabled={config?.pluginsEnabled === true}
      patchConfig={patchConfig}
      directory={directory}
      pluginId={pluginId}
      directoryResetKey={directoryResetKey}
      pluginIdResetKey={pluginIdResetKey}
      setDirectory={setDirectory}
      setPluginId={setPluginId}
      setDirectoryResetKey={setDirectoryResetKey}
      setPluginIdResetKey={setPluginIdResetKey}
      feedback={feedback}
      setFeedback={setFeedback}
      mutation={mutation}
      pageState={pageState}
      plugins={plugins.data}
      pluginsError={plugins.error}
      logsSupported={logsSupported}
      logsPluginId={logsPluginId}
      setLogsPluginId={setLogsPluginId}
      reloadBlock={
        isFocused &&
        reloadBlock?.hostId === serverId &&
        reloadBlock.epoch === reloadEpochRef.current
          ? reloadBlock
          : null
      }
      getReloadEpoch={getReloadEpoch}
      isReloadRequestCurrent={isReloadRequestCurrent}
      setReloadBlock={setReloadBlock}
      closeLogs={closeLogs}
      closeReloadBlock={closeReloadBlock}
      checkReloadBlock={checkReloadBlock}
      confirmReload={confirmReload}
      retry={retry}
      t={t}
    />
  );
}

function pluginInstallLabel(
  pending: boolean,
  action: string | undefined,
  t: (key: string) => string,
): string {
  if (pending && action === "install") return t("settings.plugins.installing");
  return t("settings.plugins.install");
}

function PluginSettingsForm({
  serverId,
  client,
  hostName,
  configEnabled,
  patchConfig,
  directory,
  pluginId,
  directoryResetKey,
  pluginIdResetKey,
  setDirectory,
  setPluginId,
  setDirectoryResetKey,
  setPluginIdResetKey,
  feedback,
  setFeedback,
  mutation,
  pageState,
  plugins,
  pluginsError,
  logsSupported,
  logsPluginId,
  setLogsPluginId,
  reloadBlock,
  getReloadEpoch,
  isReloadRequestCurrent,
  setReloadBlock,
  closeLogs,
  closeReloadBlock,
  checkReloadBlock,
  confirmReload,
  retry,
  t,
}: {
  serverId: string;
  client: ReturnType<typeof useHostRuntimeClient>;
  hostName: string;
  configEnabled: boolean;
  patchConfig: (patch: { pluginsEnabled: boolean }) => Promise<unknown>;
  directory: string;
  pluginId: string;
  directoryResetKey: number;
  pluginIdResetKey: number;
  setDirectory: (value: string) => void;
  setPluginId: (value: string) => void;
  setDirectoryResetKey: (update: (key: number) => number) => void;
  setPluginIdResetKey: (update: (key: number) => number) => void;
  feedback: { kind: "success" | "error"; message: string } | null;
  setFeedback: (value: { kind: "success" | "error"; message: string } | null) => void;
  mutation: {
    isPending: boolean;
    variables?: { action?: string; pluginId?: string };
    mutate: (operation: {
      action: string;
      pluginId?: string;
      run: () => Promise<string | null>;
    }) => void;
  };
  pageState: PluginPageState;
  plugins: PluginListItem[] | undefined;
  pluginsError: unknown;
  logsSupported: boolean;
  logsPluginId: string | null;
  setLogsPluginId: (pluginId: string | null) => void;
  reloadBlock: ReloadBlockState;
  getReloadEpoch: () => number;
  isReloadRequestCurrent: (
    hostId: string,
    epoch: number,
    client: ReturnType<typeof useHostRuntimeClient>,
  ) => boolean;
  setReloadBlock: Dispatch<SetStateAction<ReloadBlockState>>;
  closeLogs: () => void;
  closeReloadBlock: () => void;
  checkReloadBlock: () => Promise<void>;
  confirmReload: () => Promise<void>;
  retry: () => void;
  t: (key: string, values?: Record<string, string>) => string;
}) {
  const installReasonId = useId();
  const installReason =
    !mutation.isPending && !directory.trim() ? t("settings.plugins.installDisabledReason") : null;
  const install = useCallback(() => {
    beginPluginInstall({
      client,
      directory,
      pluginId,
      setFeedback,
      mutation,
      setDirectory,
      setPluginId,
      setDirectoryResetKey,
      setPluginIdResetKey,
      t,
    });
  }, [
    client,
    directory,
    mutation,
    pluginId,
    setDirectory,
    setDirectoryResetKey,
    setFeedback,
    setPluginId,
    setPluginIdResetKey,
    t,
  ]);
  const prefillManifestId = useCallback(() => {
    prefillDirectoryPluginId({ client, directory, pluginId, setPluginId, setPluginIdResetKey });
  }, [client, directory, pluginId, setPluginId, setPluginIdResetKey]);
  const action = useCallback(
    (name: PluginRowAction, plugin: PluginListItem) => {
      queuePluginRowAction({
        name,
        plugin,
        client,
        hostName,
        hostId: serverId,
        getReloadEpoch,
        isReloadRequestCurrent,
        t,
        setReloadBlock,
        setFeedback,
        mutation,
      });
    },
    [
      client,
      hostName,
      isReloadRequestCurrent,
      mutation,
      getReloadEpoch,
      serverId,
      setFeedback,
      setReloadBlock,
      t,
    ],
  );
  const toggleGlobal = useCallback(
    (enabled: boolean) => {
      setFeedback(null);
      mutation.mutate({
        action: pluginGlobalAction(enabled),
        run: () => setPluginsEnabled({ enabled, patchConfig, t }),
      });
    },
    [mutation, patchConfig, setFeedback, t],
  );
  const catalogContent = pluginCatalogContent({
    pageState,
    error: pluginsError,
    plugins,
    serverId,
    pendingPluginId: mutation.isPending ? mutation.variables?.pluginId : undefined,
    pendingAction: mutation.isPending ? pluginRowAction(mutation.variables?.action) : undefined,
    pending: mutation.isPending,
    onAction: action,
    onOpenLogs: setLogsPluginId,
    supportsLogs: logsSupported,
    onRetry: retry,
    t,
  });

  return (
    <View>
      <SettingsSection title={t("settings.plugins.title")}>
        <Alert
          variant="warning"
          title={t(pluginTrustCopyKeys().title)}
          description={t(pluginTrustCopyKeys().description)}
        />
        <View style={settingsStyles.card}>
          <View style={settingsStyles.row}>
            <View style={settingsStyles.rowContent}>
              <Text style={settingsStyles.rowTitle}>{t("settings.plugins.globalTitle")}</Text>
              <Text style={settingsStyles.rowHint}>{t("settings.plugins.globalHint")}</Text>
            </View>
            <Switch
              value={configEnabled}
              onValueChange={toggleGlobal}
              disabled={mutation.isPending}
              accessibilityLabel={t("settings.plugins.globalTitle")}
            />
          </View>
        </View>
        <View style={[settingsStyles.card, styles.install]}>
          <Field label={t("settings.plugins.directoryLabel")}>
            <FormTextInput
              initialValue=""
              resetKey={directoryResetKey}
              onChangeText={setDirectory}
              onBlur={prefillManifestId}
              placeholder={t("settings.plugins.directoryPlaceholder")}
              autoCapitalize="none"
              autoCorrect={false}
              editable={!mutation.isPending}
              accessibilityLabel={t("settings.plugins.directoryLabel")}
            />
          </Field>
          <Field label={t("settings.plugins.idLabel")} hint={t("settings.plugins.idHint")}>
            <FormTextInput
              initialValue={pluginId}
              resetKey={pluginIdResetKey}
              onChangeText={setPluginId}
              placeholder={t("settings.plugins.idPlaceholder")}
              autoCapitalize="none"
              autoCorrect={false}
              editable={!mutation.isPending}
              accessibilityLabel={t("settings.plugins.idLabel")}
            />
          </Field>
          <Button
            onPress={install}
            disabled={!directory.trim() || mutation.isPending}
            accessibilityHint={installReason ?? undefined}
            aria-describedby={installReason ? installReasonId : undefined}
          >
            {pluginInstallLabel(mutation.isPending, mutation.variables?.action, t)}
          </Button>
          <View style={styles.installReasonSlot}>
            <Text
              nativeID={installReason ? installReasonId : undefined}
              style={styles.installReason}
            >
              {installReason ?? ""}
            </Text>
          </View>
        </View>
        {feedback ? (
          <Alert
            variant={feedback.kind}
            title={feedback.message}
            testID="plugin-management-feedback"
          />
        ) : null}
        {catalogContent}
      </SettingsSection>
      {client && logsPluginId ? (
        <PluginLogsSheet
          client={client}
          pluginId={logsPluginId}
          serverId={serverId}
          onClose={closeLogs}
        />
      ) : null}
      {reloadBlock ? (
        <PluginReloadSheet
          serverId={serverId}
          blockers={reloadBlock.blockers}
          message={reloadBlock.message}
          ready={reloadBlock.ready}
          error={reloadBlock.error}
          onClose={closeReloadBlock}
          onCheckAgain={checkReloadBlock}
          onReload={confirmReload}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  install: { padding: theme.spacing[4], gap: theme.spacing[3] },
  installReasonSlot: { minHeight: theme.fontSize.sm * 2.8 },
  pluginRow: {
    padding: theme.spacing[4],
    gap: theme.spacing[3],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  pluginTitle: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
  reloadAction: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    flexShrink: 1,
    maxWidth: "100%",
    gap: theme.spacing[2],
  },
  reloadReason: {
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
    flexShrink: 1,
  },
  installReason: {
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
    lineHeight: theme.fontSize.sm * 1.4,
    flexShrink: 1,
  },
  loadAttempt: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    columnGap: theme.spacing[2],
  },
  loadAbsolute: {
    fontFamily: theme.fontFamily.mono,
  },
  error: { color: theme.colors.sendbackText, fontSize: theme.fontSize.sm },
  empty: { padding: theme.spacing[4], alignItems: "center" },
  logsState: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
    paddingVertical: theme.spacing[6],
  },
  logList: { gap: theme.spacing[2] },
  logEntry: {
    padding: theme.spacing[3],
    gap: theme.spacing[1],
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.md,
  },
  logStdout: {
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.sm,
  },
  logStderr: {
    color: theme.colors.sendbackText,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.sm,
  },
  logMessage: {
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.base,
  },
}));
