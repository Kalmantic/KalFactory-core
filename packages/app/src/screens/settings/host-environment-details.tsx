import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { useHostRuntimeSnapshot } from "@/runtime/host-runtime";
import { settingsStyles } from "@/styles/settings";
import {
  hostConnectionType,
  hostDetailFacts,
  type HostDetailFacts,
} from "@/screens/settings/host-environment";
import { useSessionStore } from "@/stores/session-store";

export function HostEnvironmentDetails({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const snapshot = useHostRuntimeSnapshot(serverId);
  const serverInfo = useSessionStore((state) => state.sessions[serverId]?.serverInfo ?? null);
  const desktopManaged =
    typeof serverInfo?.desktopManaged === "boolean" ? serverInfo.desktopManaged : null;
  const activeConnection = snapshot?.activeConnection ?? null;
  const facts = hostDetailFacts({
    desktopManaged,
    connectionType: hostConnectionType(activeConnection?.type ?? null),
    endpoint: activeConnection?.endpoint ?? null,
    remoteName: serverInfo?.hostname ?? null,
    version: serverInfo?.version ?? null,
    home: serverInfo?.home ?? null,
  });

  return (
    <View style={settingsStyles.card} testID="host-environment-details">
      <DetailRow
        label={t("settings.host.environment.detailEnvironment")}
        value={t(`settings.host.environment.${facts.environment}`)}
      />
      <DetailRow
        label={t("settings.host.environment.detailVersion")}
        value={facts.version ?? t("settings.host.environment.unknown")}
      />
      <DetailRow
        label={t("settings.host.environment.detailHome")}
        value={facts.home ?? t("settings.host.environment.unknown")}
      />
      <DetailRow
        label={t("settings.host.environment.detailEndpoint")}
        value={facts.endpoint ?? t("settings.host.environment.unknown")}
      />
      <DetailRow
        label={t("settings.host.environment.detailConnection")}
        value={connectionLabel(facts.connection, t)}
      />
    </View>
  );
}

function connectionLabel(
  connection: HostDetailFacts["connection"],
  t: (key: string) => string,
): string {
  if (connection === "local") return t("settings.host.environment.connectionLocal");
  if (connection === "tcp") return t("settings.host.environment.connectionTcp");
  if (connection === "relay") return t("settings.host.environment.connectionRelay");
  return t("settings.host.environment.unknown");
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={settingsStyles.row}>
      <Text style={settingsStyles.rowTitle}>{label}</Text>
      <Text style={settingsStyles.rowHint} selectable numberOfLines={2}>
        {value}
      </Text>
    </View>
  );
}
