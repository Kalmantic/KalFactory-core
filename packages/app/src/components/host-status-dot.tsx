import { View } from "react-native";
import { CircleX } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  hostStatusDotPresentation,
  type HostStatusDotPresentation,
} from "@/components/host-status-dot-presentation";
import { useHostRuntimeConnectionStatus } from "@/runtime/host-runtime";
import type { Theme } from "@/styles/theme";

const ThemedCircleX = withUnistyles(CircleX);
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

export function HostStatusDot({ serverId }: { serverId: string }) {
  const status = useHostRuntimeConnectionStatus(serverId);
  const presentation = hostStatusDotPresentation(status);

  return (
    <View role="status" accessibilityLabel={presentation.label} style={styles.marker}>
      <HostStatusMark presentation={presentation} />
    </View>
  );
}

function HostStatusMark({ presentation }: { presentation: HostStatusDotPresentation }) {
  if (presentation.kind === "error") {
    return <ThemedCircleX size={10} uniProps={mutedColorMapping} />;
  }
  if (presentation.kind === "ring") {
    return <View style={[styles.dot, styles.dotRing]} />;
  }
  return (
    <View
      style={[
        styles.dot,
        presentation.colorRole === "foreground" ? styles.dotOnline : styles.dotConnecting,
      ]}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  marker: {
    width: 10,
    height: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: theme.borderRadius.full,
  },
  dotOnline: {
    backgroundColor: theme.colors.foreground,
  },
  dotConnecting: {
    backgroundColor: theme.colors.foregroundMuted,
  },
  dotRing: {
    backgroundColor: "transparent",
    borderWidth: 1,
    borderColor: theme.colors.foregroundMuted,
  },
}));
