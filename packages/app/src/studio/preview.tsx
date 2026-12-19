import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import type { DeviceSize } from "./types";

export function PreviewFrame({
  url,
  label,
}: {
  url: string | null;
  device: DeviceSize;
  label: string;
  selecting: boolean;
  onPicked: (label: string) => void;
}) {
  return (
    <View style={styles.frame} testID="studio-preview">
      <Text style={styles.label}>{label}</Text>
      {url ? <Text style={styles.url}>{url}</Text> : <Text style={styles.url}>Starting…</Text>}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  frame: {
    flex: 1,
    backgroundColor: theme.colors.surface1,
    minHeight: 420,
    padding: theme.spacing[3],
  },
  label: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  url: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
