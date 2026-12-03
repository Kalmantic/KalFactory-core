import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { useHosts } from "@/runtime/host-runtime";
import { usePathname } from "expo-router";
import { useSteering } from "./use-steering";
import { SteeringChangeError, SteeringRequestRow } from "./steering-section";
import { steeringAccessCopyKey } from "./person-presentation";

export function SteeringNotices() {
  const hosts = useHosts();
  return (
    <>
      {hosts.map((host) => (
        <HostSteeringNotice key={host.serverId} serverId={host.serverId} label={host.label} />
      ))}
    </>
  );
}

function HostSteeringNotice({ serverId, label }: { serverId: string; label: string }) {
  const { t } = useTranslation();
  const controller = useSteering(serverId);
  const pathname = usePathname();
  const { state } = controller;
  if (state.status !== "loaded") return null;
  const { snapshot } = state;
  const settingsPath = `/settings/hosts/${encodeURIComponent(serverId)}/factory`;
  if (pathname === settingsPath) return null;
  if (snapshot.canManage && snapshot.pending.length > 0)
    return (
      <View style={styles.notice} testID={`steering-notice-${serverId}`}>
        <Text style={styles.text}>{t("settings.host.steering.requestsAt", { host: label })}</Text>
        <SteeringChangeError controller={controller} />
        {snapshot.pending.slice(0, 1).map((person) => (
          <SteeringRequestRow key={person.sessionId} person={person} controller={controller} />
        ))}
      </View>
    );
  if (snapshot.access.canSteer) return null;
  return (
    <View style={styles.notice} testID={`steering-viewer-${serverId}`}>
      <Text style={styles.text}>{t("settings.host.steering.watching", { host: label })}</Text>
      <Text style={styles.detail}>{t(steeringAccessCopyKey(snapshot.access))}</Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  notice: {
    backgroundColor: theme.colors.surface2,
    padding: theme.spacing[3],
    gap: theme.spacing[2],
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
  },
  text: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  detail: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
