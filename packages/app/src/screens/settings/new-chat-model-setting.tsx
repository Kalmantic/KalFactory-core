import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import type { AgentProvider } from "@openkals/protocol/agent-types";
import { CombinedModelSelector } from "@/components/combined-model-selector";
import { Button } from "@/components/ui/button";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useToast } from "@/contexts/toast-context";
import { useNewChatModelDefault } from "@/create-agent-preferences/new-chat-model";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { buildSelectableProviderSelectorProviders } from "@/provider-selection/provider-selection";
import { settingsStyles } from "@/styles/settings";

export function NewChatModelSetting({ serverId }: { serverId: string | null }) {
  const { t } = useTranslation();
  const toast = useToast();
  // On a phone the two controls go under the text, as Enter key's do, so the description keeps
  // the row's width instead of a strip beside them.
  const compact = useIsCompactFormFactor();
  const { choice, isLoading, save } = useNewChatModelDefault();
  const snapshot = useProvidersSnapshot(serverId);
  const providers = useMemo(
    () => buildSelectableProviderSelectorProviders(snapshot.entries),
    [snapshot.entries],
  );
  const [saving, setSaving] = useState(false);
  const saveChoice = useCallback(
    async (next: { providerId: string; modelId: string } | null) => {
      setSaving(true);
      try {
        await save(next);
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : t("settings.general.newChatModel.saveError"),
        );
      } finally {
        setSaving(false);
      }
    },
    [save, t, toast],
  );
  const select = useCallback(
    (providerId: AgentProvider, modelId: string) => {
      if (modelId) void saveChoice({ providerId, modelId });
    },
    [saveChoice],
  );
  const automatic = useCallback(() => {
    void saveChoice(null);
  }, [saveChoice]);
  const open = useCallback(
    () => snapshot.refetchIfStale(choice?.providerId),
    [choice?.providerId, snapshot],
  );
  const retry = useCallback(
    (provider: AgentProvider) => {
      void snapshot.refresh([provider]);
    },
    [snapshot],
  );
  return (
    <View
      style={[settingsStyles.row, settingsStyles.rowBorder, compact && styles.rowCompact]}
      testID="settings-new-chat-model"
    >
      <View style={[settingsStyles.rowContent, compact && styles.contentCompact]}>
        <Text style={settingsStyles.rowTitle}>{t("settings.general.newChatModel.label")}</Text>
        <Text style={settingsStyles.rowHint}>{t("settings.general.newChatModel.description")}</Text>
      </View>
      <View style={styles.controls}>
        <Button
          variant={choice ? "outline" : "default"}
          size="sm"
          onPress={automatic}
          disabled={saving || isLoading}
        >
          {t("settings.general.newChatModel.automatic")}
        </Button>
        <CombinedModelSelector
          providers={providers}
          selectedProvider={choice?.providerId ?? ""}
          selectedModel={choice?.modelId ?? ""}
          onSelect={select}
          isLoading={snapshot.isLoading || snapshot.isFetching}
          onOpen={open}
          onRetryProvider={retry}
          isRetryingProvider={snapshot.isRefreshing}
          disabled={saving || isLoading || !serverId}
          serverId={serverId}
          desktopPlacement="bottom-start"
          desktopMinWidth={360}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  rowCompact: {
    flexDirection: "column",
    alignItems: "stretch",
    gap: theme.spacing[3],
  },
  contentCompact: {
    marginRight: 0,
    width: "100%",
  },
  controls: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
}));
