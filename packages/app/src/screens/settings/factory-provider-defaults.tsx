import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import {
  clearHostProviderDefault,
  rememberExplicitProvider,
  resolveLaunchProvider,
  type HostProviderPreferences,
  type ProviderLaunchContext,
} from "@/provider-selection/host-provider-preference";
import {
  loadHostProviderPreferences,
  saveHostProviderPreferences,
} from "@/provider-selection/host-provider-preference-storage";
import { SettingsSection } from "@/screens/settings/settings-section";
import { FactoryProviderMenu } from "@/screens/settings/factory-provider-menu";
import { settingsStyles } from "@/styles/settings";

const CONTEXTS: readonly { id: ProviderLaunchContext; labelKey: string }[] = [
  { id: "agent", labelKey: "settings.host.factory.providerDefaults.agent" },
  { id: "factory_planning", labelKey: "settings.host.factory.providerDefaults.planning" },
  { id: "factory_station", labelKey: "settings.host.factory.providerDefaults.station" },
];

export function HostProviderDefaults({
  serverId,
  providers,
}: {
  serverId: string;
  providers: readonly { provider: string }[];
}) {
  const { t } = useTranslation();
  const [store, setStore] = useState<HostProviderPreferences | null>(null);
  const providerIds = providers.map((provider) => provider.provider);

  useEffect(() => {
    let cancelled = false;
    void loadHostProviderPreferences().then((loaded) => {
      if (!cancelled) setStore(loaded);
      return undefined;
    });
    return () => {
      cancelled = true;
    };
  }, [serverId]);

  const choose = useCallback(
    (context: ProviderLaunchContext, providerId: string | null) => {
      if (!store) return;
      const next = providerId
        ? rememberExplicitProvider(store, {
            hostId: serverId,
            context,
            providerId,
            useAsDefault: true,
          })
        : clearHostProviderDefault(store, { hostId: serverId, context });
      setStore(next);
      void saveHostProviderPreferences(next);
    },
    [serverId, store],
  );

  if (!store) return null;
  return (
    <SettingsSection title={t("settings.host.factory.providerDefaults.title")}>
      <Text style={styles.hint}>{t("settings.host.factory.providerDefaults.hint")}</Text>
      <View style={settingsStyles.card}>
        {CONTEXTS.map((context, index) => (
          <ContextRow
            key={context.id}
            label={t(context.labelKey)}
            context={context.id}
            bordered={index > 0}
            serverId={serverId}
            store={store}
            providerIds={providerIds}
            onChoose={choose}
          />
        ))}
      </View>
    </SettingsSection>
  );
}

function ContextRow({
  label,
  context,
  bordered,
  serverId,
  store,
  providerIds,
  onChoose,
}: {
  label: string;
  context: ProviderLaunchContext;
  bordered: boolean;
  serverId: string;
  store: HostProviderPreferences;
  providerIds: readonly string[];
  onChoose: (context: ProviderLaunchContext, providerId: string | null) => void;
}) {
  const { t } = useTranslation();
  const resolved = resolveLaunchProvider({
    hostId: serverId,
    context,
    store,
    readyProviderIds: providerIds,
    catalogProviderIds: providerIds,
  });
  const chooseProvider = useCallback(
    (providerId: string | null) => onChoose(context, providerId),
    [context, onChoose],
  );
  let note: string | null = null;
  if (resolved.visibleProviderId && !resolved.selectedProviderId) {
    const key = providerIds.includes(resolved.visibleProviderId)
      ? "settings.host.factory.providerDefaults.unavailable"
      : "settings.host.factory.providerDefaults.removed";
    note = t(key, { name: resolved.visibleProviderId });
  }

  return (
    <View style={[settingsStyles.row, bordered ? settingsStyles.rowBorder : null]}>
      <View style={settingsStyles.rowContent}>
        <Text style={settingsStyles.rowTitle}>{label}</Text>
        {note ? <Text style={settingsStyles.rowHint}>{note}</Text> : null}
      </View>
      <FactoryProviderMenu
        label={label}
        value={resolved.selectedProviderId}
        providers={providerIds}
        autoLabel={t("settings.host.factory.providerDefaults.auto")}
        onChange={chooseProvider}
        width={220}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  hint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    paddingHorizontal: theme.spacing[3],
    paddingTop: theme.spacing[3],
  },
}));
