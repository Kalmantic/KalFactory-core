import { useCallback, useMemo, useState } from "react";
import { useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { useHosts } from "@/runtime/host-runtime";
import {
  reloadGuardTitle,
  visibleReloadBlockers,
  type ReloadBlocker,
} from "@/screens/settings/plugin-reload-guard";
import { buildHostWorkspaceRoute } from "@/utils/host-routes";

function ReloadBlockerRow({
  blocker,
  hostLabel,
  serverId,
}: {
  blocker: ReloadBlocker;
  hostLabel: string;
  serverId: string;
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const open = useCallback(() => {
    if (!blocker.workspaceId) return;
    router.push(buildHostWorkspaceRoute(serverId, blocker.workspaceId));
  }, [blocker.workspaceId, router, serverId]);

  return (
    <View style={styles.row}>
      <Text style={styles.name}>{blocker.name}</Text>
      <Text style={styles.meta}>
        {blocker.status} · {hostLabel}
      </Text>
      {blocker.workspaceId ? (
        <Button variant="secondary" size="sm" onPress={open}>
          {t("settings.plugins.reloadGuard.open")}
        </Button>
      ) : null}
    </View>
  );
}

export function PluginReloadSheet({
  serverId,
  blockers,
  message,
  ready,
  error,
  onClose,
  onCheckAgain,
  onReload,
}: {
  serverId: string;
  blockers: readonly ReloadBlocker[];
  message: string | null;
  ready: boolean;
  error: string | null;
  onClose: () => void;
  onCheckAgain: () => Promise<void>;
  onReload: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const hosts = useHosts();
  const [expanded, setExpanded] = useState(false);
  const [checking, setChecking] = useState(false);
  const hostLabel = hosts.find((host) => host.serverId === serverId)?.label ?? serverId;
  const title = reloadGuardTitle(ready, blockers.length);
  const header = useMemo<SheetHeader>(
    () => ({
      title: title.count === undefined ? t(title.key) : t(title.key, { count: title.count }),
    }),
    [t, title.count, title.key],
  );
  const rows = visibleReloadBlockers(blockers, expanded);
  const reason =
    !ready && blockers.length === 0
      ? message?.trim() || t("settings.plugins.reloadGuard.reasonUnavailable")
      : null;
  const showAll = useCallback(() => setExpanded(true), []);
  const checkAgain = useCallback(() => {
    setChecking(true);
    void onCheckAgain().then(() => {
      setChecking(false);
      setExpanded(false);
      return undefined;
    });
  }, [onCheckAgain]);
  const reload = useCallback(() => {
    void onReload();
  }, [onReload]);

  return (
    <AdaptiveModalSheet header={header} visible onClose={onClose} testID="plugin-reload-blockers">
      {rows.map((blocker) => (
        <ReloadBlockerRow
          key={blocker.factoryId}
          blocker={blocker}
          hostLabel={hostLabel}
          serverId={serverId}
        />
      ))}
      {!expanded && blockers.length > 3 ? (
        <Button variant="secondary" size="sm" onPress={showAll}>
          {t("settings.plugins.reloadGuard.showAll")}
        </Button>
      ) : null}
      {reason ? <Text style={styles.reason}>{reason}</Text> : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <View style={styles.actions}>
        <Button variant="secondary" size="sm" onPress={checkAgain} disabled={checking}>
          {checking
            ? t("settings.plugins.reloadGuard.checking")
            : t("settings.plugins.reloadGuard.checkAgain")}
        </Button>
        {ready ? (
          <Button variant="secondary" size="sm" onPress={reload} testID="plugin-reload-confirm">
            {t("settings.plugins.actions.reload")}
          </Button>
        ) : null}
      </View>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    gap: theme.spacing[1],
    marginBottom: theme.spacing[3],
  },
  name: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  meta: {
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.sm,
  },
  error: {
    color: theme.colors.sendbackText,
    fontSize: theme.fontSize.sm,
  },
  reason: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  actions: {
    flexDirection: "row",
    gap: theme.spacing[2],
    marginTop: theme.spacing[3],
  },
}));
