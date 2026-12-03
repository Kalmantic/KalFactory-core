import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { toErrorMessage } from "@/utils/error-messages";
import { FACTORY_PLUGIN_ID } from "./factory-run-launch";
import { useHostHasFactory } from "./use-run-mode-chat";

interface NoticeSettings {
  maxParallelInstances: number;
}

function readNoticeSettings(value: unknown): (NoticeSettings & { seen: boolean }) | null {
  const record = value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  const settings =
    record?.settings && typeof record.settings === "object"
      ? (record.settings as Record<string, unknown>)
      : null;
  if (!settings || typeof settings.maxParallelInstances !== "number") return null;
  return {
    maxParallelInstances: settings.maxParallelInstances,
    seen: settings.accessNoticeSeen === true,
  };
}

/**
 * Factory agents run with full access unless the user scopes them down. The
 * first time a host with Factory is used, say so once, with the choice.
 */
export function FactoryAccessNotice({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const hasFactory = useHostHasFactory(serverId);
  const [settings, setSettings] = useState<NoticeSettings | null>(null);
  const [pendingChoice, setPendingChoice] = useState<"full" | "scoped" | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (!client || !connected || !hasFactory) return;
    let cancelled = false;
    void client
      .invokePluginRpc(FACTORY_PLUGIN_ID, "factory.settings.get", {})
      .then((result) => {
        const read = readNoticeSettings(result);
        if (!cancelled && read && !read.seen) setSettings(read);
        return undefined;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [client, connected, hasFactory]);

  const choose = useCallback(
    async (agentAccess: "full" | "scoped") => {
      if (!client || !settings || pendingChoice) return;
      setPendingChoice(agentAccess);
      setSaveError(null);
      try {
        const latest = await client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.settings.get", {});
        const current = readNoticeSettings(latest);
        if (!current) throw new Error(t("common.errors.error"));
        const result = await client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.settings.set", {
          maxParallelInstances: current.maxParallelInstances,
          // Access choices do not own the current station pins; the host retains them.
          agentAccess,
          accessNoticeSeen: true,
        });
        const reply =
          result && typeof result === "object" ? (result as Record<string, unknown>) : null;
        if (reply?.ok !== true) {
          throw new Error(
            typeof reply?.message === "string" ? reply.message : t("common.errors.error"),
          );
        }
        setSettings(null);
      } catch (error) {
        setSaveError(toErrorMessage(error));
      } finally {
        setPendingChoice(null);
      }
    },
    [client, pendingChoice, settings, t],
  );
  const keepFull = useCallback(() => void choose("full"), [choose]);
  const scopeDown = useCallback(() => void choose("scoped"), [choose]);

  if (!settings) return null;
  return (
    <View style={styles.card} testID="factory-access-notice" accessibilityRole="alert">
      <Text style={styles.title}>{t("settings.host.factory.agents.noticeTitle")}</Text>
      <Text style={styles.body}>{t("settings.host.factory.agents.noticeBody")}</Text>
      <View style={styles.row}>
        <Button
          variant="secondary"
          size="sm"
          onPress={keepFull}
          disabled={pendingChoice !== null}
          loading={pendingChoice === "full"}
          testID="factory-access-notice-keep"
        >
          {t("settings.host.factory.agents.noticeKeep")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onPress={scopeDown}
          disabled={pendingChoice !== null}
          loading={pendingChoice === "scoped"}
          testID="factory-access-notice-scope"
        >
          {t("settings.host.factory.agents.noticeScope")}
        </Button>
      </View>
      {saveError ? (
        <Text accessibilityRole="alert" style={styles.error} testID="factory-access-notice-error">
          {saveError}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: {
    alignSelf: "center",
    maxWidth: 560,
    marginTop: theme.spacing[4],
    marginHorizontal: theme.spacing[4],
    padding: theme.spacing[4],
    gap: theme.spacing[2],
    borderRadius: theme.borderRadius.xl,
    backgroundColor: theme.colors.surface1,
  },
  title: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foreground,
  },
  body: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    lineHeight: theme.fontSize.sm * 1.5,
  },
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
    marginTop: theme.spacing[1],
  },
  error: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.sendbackText,
  },
}));
