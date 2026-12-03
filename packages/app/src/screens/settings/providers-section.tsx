import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "expo-router";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import {
  Pressable,
  Text,
  View,
  type GestureResponderEvent,
  type PressableStateCallbackType,
} from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { useIsCompactFormFactor } from "@/constants/layout";
import { settingsStyles } from "@/styles/settings";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useHostFeature } from "@/runtime/host-features";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { buildProviderDefinitions } from "@/utils/provider-definitions";
import {
  buildAcpProviderConfigPatch,
  type AcpProviderCatalogItem,
} from "@/hooks/use-acp-provider-catalog";
import { CauseEmpty } from "@/components/cause-empty";
import { ProviderCatalogList } from "@/components/provider-catalog-list";
import { getProviderIcon } from "@/components/provider-icons";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { Switch } from "@/components/ui/switch";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SettingsSection } from "@/screens/settings/settings-section";
import { AdaptiveRenameModal } from "@/components/rename-modal";
import { useProviderSettingsStore } from "@/stores/provider-settings-store";
import { confirmDialog } from "@/utils/confirm-dialog";
import { filterSelectableModels } from "@/provider-selection/model-catalog";
import { classifyProviderReadiness } from "@/provider-selection/provider-readiness";
import { ChevronRight, MoreHorizontal, Trash2 } from "lucide-react-native";
import { buildSettingsHostSectionRoute } from "@/utils/host-routes";
import {
  providerFailureBody,
  safeProviderFailureReason,
} from "@/screens/settings/provider-failure-copy";
import {
  providerStatusDotColorRole,
  type ProviderStatusTone,
} from "@/screens/settings/provider-status-dot";

type ProviderDefinition = ReturnType<typeof buildProviderDefinitions>[number];
type ProviderEntry = NonNullable<ReturnType<typeof useProvidersSnapshot>["entries"]>[number];

interface ProviderStatus {
  tone: ProviderStatusTone;
  label: string;
  modelCount: number | null;
}

function readinessLabel(
  kind: ReturnType<typeof classifyProviderReadiness>["kind"],
  t: TFunction,
): string {
  if (kind === "ready") return t("settings.providers.readiness.ready");
  if (kind === "checking") return t("settings.providers.readiness.checking");
  if (kind === "login_required") return t("settings.providers.readiness.authenticationNeeded");
  if (kind === "quota_limited") {
    return t("settings.providers.readiness.needsAttention");
  }
  return t("settings.providers.readiness.unavailable");
}

function getProviderStatus(
  status: string,
  enabled: boolean,
  modelCount: number,
  error: string | null | undefined,
  authStatus: ProviderEntry["authStatus"],
  t: TFunction,
): ProviderStatus {
  if (!enabled)
    return { tone: "muted", label: t("settings.providers.statuses.disabled"), modelCount: null };
  const readiness = classifyProviderReadiness({ status, error, authStatus });
  if (readiness.kind === "ready") {
    return {
      tone: "success",
      label: readinessLabel(readiness.kind, t),
      modelCount: modelCount > 0 ? modelCount : null,
    };
  }
  if (readiness.kind === "checking") {
    return { tone: "loading", label: readinessLabel(readiness.kind, t), modelCount: null };
  }
  if (!readiness.blocking) {
    return { tone: "warning", label: readinessLabel(readiness.kind, t), modelCount: null };
  }
  return { tone: "danger", label: readinessLabel(readiness.kind, t), modelCount: null };
}

interface ProviderRowProps {
  def: ProviderDefinition;
  entry: ProviderEntry;
  enabled: boolean;
  isToggling: boolean;
  isRemoving: boolean;
  canRemove: boolean;
  isOffline: boolean;
  isFirst: boolean;
  onPress: (providerId: string) => void;
  onToggleEnabled: (providerId: string, enabled: boolean) => void;
  onRemove: (providerId: string, providerLabel: string) => void;
  onRename?: (providerId: string, providerLabel: string) => void;
}

function stopPressInPropagation(event: GestureResponderEvent) {
  event.stopPropagation();
}

interface ProviderActionsMenuProps {
  providerId: string;
  providerLabel: string;
  isRemoving: boolean;
  iconSize: number;
  foregroundColor: string;
  foregroundMutedColor: string;
  dangerColor: string;
  onRemove: (providerId: string, providerLabel: string) => void;
}

function ProviderActionsMenu({
  providerId,
  providerLabel,
  isRemoving,
  iconSize,
  foregroundColor,
  foregroundMutedColor,
  dangerColor,
  onRemove,
}: ProviderActionsMenuProps) {
  const { t } = useTranslation();
  const handleRemove = useCallback(() => {
    onRemove(providerId, providerLabel);
  }, [onRemove, providerId, providerLabel]);
  const triggerStyle = useCallback(
    ({
      pressed,
      hovered,
      open,
    }: PressableStateCallbackType & { hovered?: boolean; open?: boolean }) => [
      styles.menuButton,
      (hovered || open) && styles.menuButtonHovered,
      pressed && styles.menuButtonPressed,
    ],
    [],
  );
  const trashLeading = useMemo(() => <Trash2 size={16} color={dangerColor} />, [dangerColor]);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={isRemoving}
        hitSlop={8}
        onPressIn={stopPressInPropagation}
        style={triggerStyle}
        accessibilityRole="button"
        accessibilityLabel={t("settings.providers.actions.menu", { name: providerLabel })}
        testID={`provider-actions-${providerId}`}
      >
        {({ hovered, open }) => (
          <MoreHorizontal
            size={iconSize}
            color={hovered || open ? foregroundColor : foregroundMutedColor}
          />
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" width={220}>
        <DropdownMenuItem
          destructive
          leading={trashLeading}
          onSelect={handleRemove}
          status={isRemoving ? "pending" : "idle"}
          pendingLabel={t("settings.providers.actions.removing")}
          testID={`provider-remove-${providerId}`}
        >
          {t("settings.providers.actions.remove")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ProviderNameLine({
  label,
  status,
  compact,
  onRename,
}: {
  label: string;
  status: ProviderStatus;
  compact: boolean;
  onRename?: () => void;
}) {
  const { t } = useTranslation();
  const name = (
    <Text style={[settingsStyles.rowTitle, styles.providerName]} numberOfLines={1}>
      {label}
    </Text>
  );
  return (
    <View style={styles.titleRow}>
      {onRename ? (
        // Click the name to rename the provider; the rest of the row opens its details.
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("settings.providers.actions.renameTitle")}
          onPressIn={stopPressInPropagation}
          onPress={onRename}
          hitSlop={4}
          style={styles.providerNameButton}
        >
          {name}
        </Pressable>
      ) : (
        name
      )}
      {compact ? null : <Text style={styles.separator}>·</Text>}
      <StatusIndicator status={status} compact={compact} />
    </View>
  );
}

function ProviderRow({
  def,
  entry,
  enabled,
  isToggling,
  isRemoving,
  canRemove,
  isOffline,
  isFirst,
  onPress,
  onToggleEnabled,
  onRemove,
  onRename,
}: ProviderRowProps) {
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  const isCompact = useIsCompactFormFactor();
  const ProviderIcon = getProviderIcon(def.id);
  const providerError =
    enabled &&
    !isOffline &&
    entry.status === "error" &&
    typeof entry.error === "string" &&
    entry.error.trim().length > 0
      ? entry.error.trim()
      : null;
  const modelCount = filterSelectableModels(entry.models ?? null)?.length ?? 0;
  const providerStatus = useMemo(
    () =>
      isOffline
        ? { tone: "muted" as const, label: t("common.connectionStatus.offline"), modelCount: null }
        : getProviderStatus(entry.status, enabled, modelCount, entry.error, entry.authStatus, t),
    [entry.authStatus, entry.error, entry.status, enabled, isOffline, modelCount, t],
  );

  const handlePress = useCallback(() => {
    if (isOffline || isToggling || isRemoving) return;
    onPress(def.id);
  }, [def.id, isOffline, isRemoving, isToggling, onPress]);
  const handleRename = useMemo(
    () => (onRename && !isOffline ? () => onRename(def.id, def.label) : undefined),
    [def.id, def.label, isOffline, onRename],
  );
  const handleToggleValueChange = useCallback(
    (value: boolean) => {
      onToggleEnabled(def.id, value);
    },
    [def.id, onToggleEnabled],
  );
  const rowStyle = useCallback(
    ({ pressed, hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
      settingsStyles.row,
      !isFirst && settingsStyles.rowBorder,
      styles.row,
      hovered && styles.rowHovered,
      pressed && styles.rowPressed,
    ],
    [isFirst],
  );

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Pressable
          style={rowStyle}
          onPress={handlePress}
          disabled={isOffline || isToggling || isRemoving}
          accessibilityRole="button"
          accessibilityLabel={`${t("settings.providers.providerDetails", { name: def.label })} · ${providerStatus.label}`}
        >
          {({ hovered }: PressableStateCallbackType & { hovered?: boolean }) => (
            <>
              <View style={styles.rowContent}>
                <ChevronRight
                  size={theme.iconSize.sm}
                  color={hovered ? theme.colors.foreground : theme.colors.foregroundMuted}
                />
                <ProviderIcon size={theme.iconSize.md} color={theme.colors.foreground} />
                <View style={styles.textColumn}>
                  <ProviderNameLine
                    label={def.label}
                    status={providerStatus}
                    compact={isCompact}
                    onRename={handleRename}
                  />
                  {providerError && !isCompact ? (
                    <Text style={styles.errorText} numberOfLines={3}>
                      {providerError}
                    </Text>
                  ) : null}
                </View>
              </View>
              <View style={styles.trailingControls}>
                <Switch
                  value={enabled}
                  onValueChange={handleToggleValueChange}
                  disabled={isOffline || isToggling || isRemoving}
                  accessibilityLabel={t("settings.providers.enableProvider", { name: def.label })}
                />
                <View style={styles.menuSlot}>
                  {canRemove && !isOffline ? (
                    <ProviderActionsMenu
                      providerId={def.id}
                      providerLabel={def.label}
                      isRemoving={isRemoving}
                      iconSize={theme.iconSize.sm}
                      foregroundColor={theme.colors.foreground}
                      foregroundMutedColor={theme.colors.foregroundMuted}
                      dangerColor={theme.colors.sendbackText}
                      onRemove={onRemove}
                    />
                  ) : null}
                </View>
              </View>
            </>
          )}
        </Pressable>
      </TooltipTrigger>
      <TooltipContent side="top" align="start" offset={8}>
        <Text style={styles.providerNameTooltip}>{def.label}</Text>
      </TooltipContent>
    </Tooltip>
  );
}

function getDotColor(
  tone: ProviderStatusTone,
  theme: ReturnType<typeof useUnistyles>["theme"],
): string {
  return theme.colors[providerStatusDotColorRole(tone)];
}

function StatusIndicator({ status, compact }: { status: ProviderStatus; compact: boolean }) {
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  const dotStyle = useMemo(
    () => [styles.statusDot, { backgroundColor: getDotColor(status.tone, theme) }],
    [status.tone, theme],
  );

  return (
    <View style={styles.statusRow}>
      {status.tone === "loading" ? (
        <LoadingSpinner size={10} color={theme.colors.foregroundMuted} />
      ) : (
        <View style={dotStyle} />
      )}
      <Text style={styles.statusLabel}>{status.label}</Text>
      {!compact && status.modelCount !== null ? (
        <>
          <Text style={styles.separator}>·</Text>
          <Text style={styles.statusLabel}>
            {status.modelCount === 1
              ? t("settings.providers.models.one")
              : t("settings.providers.models.many", { count: status.modelCount })}
          </Text>
        </>
      ) : null}
    </View>
  );
}

type ProviderConfigFailure = {
  title: string;
  body: string;
} & (
  | { kind: "enabled"; providerId: string; enabled: boolean }
  | { kind: "remove"; providerId: string; providerLabel: string }
  | { kind: "install"; entry: AcpProviderCatalogItem }
);

type FailureRetryState = "ready" | "retrying-current" | "waiting-other";

function failureRetryState(
  failure: ProviderConfigFailure | null,
  retryingFailure: ProviderConfigFailure | null,
): FailureRetryState {
  if (!retryingFailure) return "ready";
  return failure === retryingFailure ? "retrying-current" : "waiting-other";
}

function providerFailureCopy(t: TFunction, title: string, name: string, error: unknown) {
  return {
    title,
    body: providerFailureBody({
      reason: safeProviderFailureReason(error, t("settings.providers.failure.rejected")),
      unchanged: t("settings.providers.failure.unchanged", { name }),
      tryAgain: t("settings.providers.failure.tryAgain"),
    }),
  };
}

function providerFailureName(
  failure: ProviderConfigFailure,
  entries: ProviderEntry[] | undefined,
): string {
  if (failure.kind === "enabled") {
    return (
      entries?.find((entry) => entry.provider === failure.providerId)?.label ?? failure.providerId
    );
  }
  if (failure.kind === "remove") return failure.providerLabel;
  return failure.entry.title;
}

async function submitProviderFailureRetry(
  failure: ProviderConfigFailure,
  patchConfig: ReturnType<typeof useDaemonConfig>["patchConfig"],
  refresh: ReturnType<typeof useProvidersSnapshot>["refresh"],
): Promise<void> {
  if (failure.kind === "enabled") {
    await patchConfig({ providers: { [failure.providerId]: { enabled: failure.enabled } } });
    return;
  }
  if (failure.kind === "remove") {
    await patchConfig({ removeProviders: [failure.providerId] });
    return;
  }
  await patchConfig(buildAcpProviderConfigPatch(failure.entry));
  await refresh([failure.entry.id]);
}

function ProviderFailureCallout({
  title,
  body,
  onRetry,
  retryState,
}: {
  title: string;
  body: string;
  onRetry: () => void;
  retryState: FailureRetryState;
}) {
  const { t } = useTranslation();
  const actionLabel =
    retryState === "retrying-current"
      ? t("settings.providers.retrying")
      : t("common.actions.retry");
  return (
    <View style={styles.failure} testID="providers-failure">
      <Text style={styles.failureTitle}>{title}</Text>
      <Text style={styles.failureBody}>{body}</Text>
      {retryState === "waiting-other" ? (
        <Text style={styles.failureBody}>
          {t("settings.providers.failure.waitForCurrentChange")}
        </Text>
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={actionLabel}
        disabled={retryState !== "ready"}
        onPress={onRetry}
      >
        <Text style={styles.failureAction}>{actionLabel}</Text>
      </Pressable>
    </View>
  );
}

function ProviderCatalogBody({
  t,
  hasServer,
  isConnected,
  isLoading,
  isRefreshing,
  providerDefinitions,
  entries,
  pendingProviderId,
  removingProviderId,
  supportsProviderRemoval,
  onRetry,
  onOpenProviders,
  failure,
  onRetryFailure,
  retryingFailure,
  onPress,
  onToggleEnabled,
  onRemove,
  onRename,
}: {
  t: TFunction;
  hasServer: boolean;
  isConnected: boolean;
  isLoading: boolean;
  isRefreshing: boolean;
  providerDefinitions: ProviderDefinition[];
  entries: ProviderEntry[] | undefined;
  pendingProviderId: string | null;
  removingProviderId: string | null;
  supportsProviderRemoval: boolean;
  onRetry: () => void;
  onOpenProviders: () => void;
  failure: ProviderConfigFailure | null;
  onRetryFailure: () => void;
  retryingFailure: ProviderConfigFailure | null;
  onPress: (providerId: string) => void;
  onToggleEnabled: (providerId: string, enabled: boolean) => void;
  onRemove: (providerId: string, providerLabel: string) => void;
  onRename: (providerId: string, providerLabel: string) => void;
}) {
  const catalog = renderProviderCatalog({
    t,
    hasServer,
    isConnected,
    isLoading,
    isRefreshing,
    providerDefinitions,
    entries,
    pendingProviderId,
    removingProviderId,
    supportsProviderRemoval,
    onRetry,
    onOpenProviders,
    onPress,
    onToggleEnabled,
    onRemove,
    onRename,
  });
  return (
    <>
      {failure && hasServer && isConnected ? (
        <ProviderFailureCallout
          title={failure.title}
          body={failure.body}
          onRetry={onRetryFailure}
          retryState={failureRetryState(failure, retryingFailure)}
        />
      ) : null}
      {catalog}
    </>
  );
}

function renderProviderCatalog({
  t,
  hasServer,
  isConnected,
  isLoading,
  isRefreshing,
  providerDefinitions,
  entries,
  pendingProviderId,
  removingProviderId,
  supportsProviderRemoval,
  onRetry,
  onOpenProviders,
  onPress,
  onToggleEnabled,
  onRemove,
  onRename,
}: Omit<
  Parameters<typeof ProviderCatalogBody>[0],
  "failure" | "onRetryFailure" | "retryingFailure"
>) {
  const isOffline = !hasServer || !isConnected;
  const offlineNotice = isOffline ? (
    <CauseEmpty
      title={t("common.emptyCause.hostOffline.title")}
      detail={t("common.emptyCause.hostOffline.detail")}
      actionLabel={t("common.emptyCause.hostOffline.action")}
      pending={isRefreshing}
      pendingLabel={t("settings.providers.retrying")}
      onAction={onRetry}
      testID="providers-host-offline"
    />
  ) : null;
  if (isOffline && providerDefinitions.length === 0) return offlineNotice;
  if (!isOffline && isLoading) {
    return (
      <View style={[settingsStyles.card, styles.emptyCard]}>
        <Text style={styles.emptyText}>{t("settings.providers.loading")}</Text>
      </View>
    );
  }
  if (!isOffline && providerDefinitions.length === 0) {
    return (
      <CauseEmpty
        title={t("common.emptyCause.noProvider.title")}
        detail={t("common.emptyCause.noProvider.detail")}
        actionLabel={t("common.emptyCause.noProvider.action")}
        onAction={onOpenProviders}
        testID="providers-empty"
      />
    );
  }
  return (
    <>
      {offlineNotice}
      {!isOffline && isRefreshing ? (
        <Text style={styles.updating}>{t("settings.providers.updating")}</Text>
      ) : null}
      <View style={settingsStyles.card}>
        {providerDefinitions.map((def, index) => {
          const entry = entries?.find((candidate) => candidate.provider === def.id);
          if (!entry) return null;
          return (
            <ProviderRow
              key={def.id}
              def={def}
              entry={entry}
              enabled={entry.enabled ?? true}
              isToggling={pendingProviderId === def.id}
              isRemoving={removingProviderId === def.id}
              canRemove={supportsProviderRemoval && entry.source === "custom"}
              isOffline={isOffline}
              isFirst={index === 0}
              onPress={onPress}
              onToggleEnabled={onToggleEnabled}
              onRemove={onRemove}
              onRename={onRename}
            />
          );
        })}
      </View>
    </>
  );
}

export interface ProvidersSectionProps {
  serverId: string;
}

export function ProvidersSection({ serverId }: ProvidersSectionProps) {
  const { t } = useTranslation();
  const router = useRouter();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const supportsProviderRemoval = useHostFeature(serverId, "providerRemoval");
  const { entries, isLoading, isRefreshing, refresh } = useProvidersSnapshot(serverId);
  const { patchConfig } = useDaemonConfig(serverId);
  const openProviderSettings = useProviderSettingsStore((state) => state.open);
  const [pendingProviderId, setPendingProviderId] = useState<string | null>(null);
  const toggleOperationTokensRef = useRef(new Map<string, symbol>());
  const [removingProviderId, setRemovingProviderId] = useState<string | null>(null);
  const removingProviderIdRef = useRef<string | null>(null);
  const removingOperationTokenRef = useRef<symbol | null>(null);
  const [installingProviderId, setInstallingProviderId] = useState<string | null>(null);
  const installingOperationTokenRef = useRef<symbol | null>(null);
  const [failure, setFailure] = useState<ProviderConfigFailure | null>(null);
  const [retryingFailure, setRetryingFailure] = useState<ProviderConfigFailure | null>(null);
  const retryingFailureRef = useRef<ProviderConfigFailure | null>(null);
  const serverScope = useMemo(() => Symbol(serverId), [serverId]);
  const serverScopeRef = useRef(serverScope);

  useEffect(() => {
    serverScopeRef.current = serverScope;
    retryingFailureRef.current = null;
    toggleOperationTokensRef.current.clear();
    removingProviderIdRef.current = null;
    removingOperationTokenRef.current = null;
    installingOperationTokenRef.current = null;
    setRetryingFailure(null);
    setPendingProviderId(null);
    setRemovingProviderId(null);
    setInstallingProviderId(null);
    setFailure(null);
  }, [serverScope]);

  const clearFailureForNewMutation = useCallback(() => {
    if (!retryingFailureRef.current) setFailure(null);
  }, []);

  const providerDefinitions = useMemo(() => buildProviderDefinitions(entries), [entries]);
  const hasServer = serverId.length > 0;

  const retryProviders = useCallback(() => {
    if (isRefreshing) return;
    void refresh();
  }, [isRefreshing, refresh]);
  const openProviders = useCallback(() => {
    router.push(buildSettingsHostSectionRoute(serverId, "providers"));
  }, [router, serverId]);

  const handleOpenProviderSettings = useCallback(
    (providerId: string) => {
      openProviderSettings({ serverId, provider: providerId });
    },
    [openProviderSettings, serverId],
  );

  const handleToggleEnabled = useCallback(
    async (providerId: string, enabled: boolean) => {
      if (toggleOperationTokensRef.current.has(providerId)) return;
      const operationToken = Symbol();
      toggleOperationTokensRef.current.set(providerId, operationToken);
      clearFailureForNewMutation();
      setPendingProviderId(providerId);
      try {
        await patchConfig({ providers: { [providerId]: { enabled } } });
      } catch (error) {
        if (serverScopeRef.current !== serverScope) return;
        const name = entries?.find((entry) => entry.provider === providerId)?.label ?? providerId;
        setFailure({
          kind: "enabled",
          providerId,
          enabled,
          ...providerFailureCopy(t, t("settings.providers.updateErrorTitle"), name, error),
        });
      } finally {
        if (toggleOperationTokensRef.current.get(providerId) === operationToken) {
          toggleOperationTokensRef.current.delete(providerId);
          setPendingProviderId((current) => (current === providerId ? null : current));
        }
      }
    },
    [clearFailureForNewMutation, entries, patchConfig, serverScope, t],
  );

  const [renaming, setRenaming] = useState<{ providerId: string; label: string } | null>(null);
  const openRename = useCallback((providerId: string, label: string) => {
    setRenaming({ providerId, label });
  }, []);
  const closeRename = useCallback(() => setRenaming(null), []);
  const submitRename = useCallback(
    async (label: string) => {
      if (!renaming) return;
      await patchConfig({ providers: { [renaming.providerId]: { label: label.trim() } } });
    },
    [patchConfig, renaming],
  );

  const writeProviderRemoval = useCallback(
    async (providerId: string, providerLabel: string) => {
      if (removingProviderIdRef.current) return;
      const operationToken = Symbol();
      removingProviderIdRef.current = providerId;
      removingOperationTokenRef.current = operationToken;
      setRemovingProviderId(providerId);
      clearFailureForNewMutation();
      try {
        await patchConfig({ removeProviders: [providerId] });
      } catch (error) {
        if (serverScopeRef.current !== serverScope) return;
        setFailure({
          kind: "remove",
          providerId,
          providerLabel,
          ...providerFailureCopy(
            t,
            t("settings.providers.remove.errorTitle"),
            providerLabel,
            error,
          ),
        });
      } finally {
        if (removingOperationTokenRef.current === operationToken) {
          removingOperationTokenRef.current = null;
          removingProviderIdRef.current = null;
          setRemovingProviderId((current) => (current === providerId ? null : current));
        }
      }
    },
    [clearFailureForNewMutation, patchConfig, serverScope, t],
  );

  const handleRemoveProvider = useCallback(
    async (providerId: string, providerLabel: string) => {
      if (removingProviderIdRef.current) return;
      const operationToken = Symbol();
      removingProviderIdRef.current = providerId;
      removingOperationTokenRef.current = operationToken;
      setRemovingProviderId(providerId);
      const confirmed = await confirmDialog({
        title: t("settings.providers.remove.confirmTitle", { name: providerLabel }),
        message: t("settings.providers.remove.confirmMessage"),
        confirmLabel: t("settings.providers.remove.confirm"),
        destructive: true,
      });
      if (removingOperationTokenRef.current === operationToken) {
        removingOperationTokenRef.current = null;
        removingProviderIdRef.current = null;
        setRemovingProviderId((current) => (current === providerId ? null : current));
      }
      if (!confirmed || serverScopeRef.current !== serverScope) return;
      await writeProviderRemoval(providerId, providerLabel);
    },
    [serverScope, t, writeProviderRemoval],
  );

  const handleInstall = useCallback(
    async (entry: AcpProviderCatalogItem) => {
      if (installingOperationTokenRef.current) return;
      const operationToken = Symbol();
      installingOperationTokenRef.current = operationToken;
      clearFailureForNewMutation();
      setInstallingProviderId(entry.id);
      try {
        await patchConfig(buildAcpProviderConfigPatch(entry));
        await refresh([entry.id]);
      } catch (error) {
        if (serverScopeRef.current !== serverScope) return;
        setFailure({
          kind: "install",
          entry,
          ...providerFailureCopy(t, t("settings.providers.addErrorTitle"), entry.title, error),
        });
      } finally {
        if (installingOperationTokenRef.current === operationToken) {
          installingOperationTokenRef.current = null;
          setInstallingProviderId((current) => (current === entry.id ? null : current));
        }
      }
    },
    [clearFailureForNewMutation, patchConfig, refresh, serverScope, t],
  );

  const retryFailure = useCallback(async () => {
    if (!failure || retryingFailureRef.current) return;
    const retryTarget = failure;
    if (
      retryTarget.kind === "enabled" &&
      toggleOperationTokensRef.current.has(retryTarget.providerId)
    )
      return;
    if (retryTarget.kind === "remove" && removingProviderIdRef.current) return;
    if (retryTarget.kind === "install" && installingOperationTokenRef.current) return;
    retryingFailureRef.current = retryTarget;
    setRetryingFailure(retryTarget);
    const operationToken = Symbol();
    if (retryTarget.kind === "enabled") {
      toggleOperationTokensRef.current.set(retryTarget.providerId, operationToken);
      setPendingProviderId(retryTarget.providerId);
    } else if (retryTarget.kind === "remove") {
      removingProviderIdRef.current = retryTarget.providerId;
      removingOperationTokenRef.current = operationToken;
      setRemovingProviderId(retryTarget.providerId);
    } else {
      installingOperationTokenRef.current = operationToken;
      setInstallingProviderId(retryTarget.entry.id);
    }
    try {
      await submitProviderFailureRetry(retryTarget, patchConfig, refresh);
      if (serverScopeRef.current === serverScope) {
        setFailure((current) => (current === retryTarget ? null : current));
      }
    } catch (error) {
      if (serverScopeRef.current === serverScope) {
        const name = providerFailureName(retryTarget, entries);
        setFailure((current) =>
          current === retryTarget
            ? { ...retryTarget, ...providerFailureCopy(t, retryTarget.title, name, error) }
            : current,
        );
      }
    } finally {
      if (retryTarget.kind === "enabled") {
        if (toggleOperationTokensRef.current.get(retryTarget.providerId) === operationToken) {
          toggleOperationTokensRef.current.delete(retryTarget.providerId);
          setPendingProviderId((current) => (current === retryTarget.providerId ? null : current));
        }
      } else if (retryTarget.kind === "remove") {
        if (removingOperationTokenRef.current === operationToken) {
          removingOperationTokenRef.current = null;
          removingProviderIdRef.current = null;
          setRemovingProviderId((current) => (current === retryTarget.providerId ? null : current));
        }
      } else {
        if (installingOperationTokenRef.current === operationToken) {
          installingOperationTokenRef.current = null;
          setInstallingProviderId((current) => (current === retryTarget.entry.id ? null : current));
        }
      }
      if (retryingFailureRef.current === retryTarget) {
        retryingFailureRef.current = null;
        setRetryingFailure(null);
      }
    }
  }, [entries, failure, patchConfig, refresh, serverScope, t]);

  return (
    <>
      <SettingsSection
        title={t("settings.providers.title")}
        testID="host-page-providers-card"
        style={styles.sectionSpacing}
      >
        <ProviderCatalogBody
          t={t}
          hasServer={hasServer}
          isConnected={isConnected}
          isLoading={isLoading}
          isRefreshing={isRefreshing}
          providerDefinitions={providerDefinitions}
          entries={entries}
          pendingProviderId={pendingProviderId}
          removingProviderId={removingProviderId}
          supportsProviderRemoval={supportsProviderRemoval}
          onRetry={retryProviders}
          onOpenProviders={openProviders}
          onPress={handleOpenProviderSettings}
          onToggleEnabled={handleToggleEnabled}
          onRemove={handleRemoveProvider}
          onRename={openRename}
          failure={failure}
          onRetryFailure={retryFailure}
          retryingFailure={retryingFailure}
        />
        <AdaptiveRenameModal
          visible={renaming !== null}
          title={t("settings.providers.actions.renameTitle")}
          initialValue={renaming?.label ?? ""}
          onClose={closeRename}
          onSubmit={submitRename}
          maxLength={60}
          testID="provider-rename-modal"
        />
      </SettingsSection>

      {hasServer && isConnected ? (
        <SettingsSection
          title={t("settings.providers.addProvider")}
          testID="host-page-add-provider-card"
          style={styles.addProviderSection}
        >
          <ProviderCatalogList
            serverId={serverId}
            installingProviderId={installingProviderId}
            onInstall={handleInstall}
          />
        </SettingsSection>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  sectionSpacing: {
    marginBottom: theme.spacing[4],
  },
  addProviderSection: {
    marginTop: theme.spacing[4],
  },
  emptyCard: {
    padding: theme.spacing[4],
    alignItems: "center",
  },
  emptyText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  updating: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  failure: {
    alignItems: "flex-start",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
  },
  failureTitle: {
    color: theme.colors.sendbackText,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  failureBody: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  failureAction: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  row: {
    gap: theme.spacing[3],
    minHeight: 56,
  },
  rowHovered: {
    backgroundColor: theme.colors.surface0,
  },
  rowPressed: {
    backgroundColor: theme.colors.surface0,
  },
  rowContent: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  textColumn: {
    flex: 1,
    minWidth: 0,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minWidth: 0,
  },
  providerName: {
    flexShrink: 1,
    minWidth: 0,
  },
  providerNameButton: {
    flexShrink: 1,
    minWidth: 0,
  },
  providerNameTooltip: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 0,
    gap: theme.spacing[1.5],
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: theme.borderRadius.full,
  },
  statusLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  separator: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  errorText: {
    color: theme.colors.sendbackText,
    fontSize: theme.fontSize.sm,
    marginTop: theme.spacing[1],
  },
  trailingControls: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 0,
    gap: theme.spacing[1],
  },
  menuButton: {
    width: 32,
    height: 32,
    borderRadius: theme.borderRadius.lg,
    alignItems: "center",
    justifyContent: "center",
  },
  menuSlot: {
    width: 32,
    height: 32,
  },
  menuButtonHovered: {
    backgroundColor: theme.colors.surface2,
  },
  menuButtonPressed: {
    backgroundColor: theme.colors.surface3,
  },
}));
