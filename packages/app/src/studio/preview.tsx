import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import type { DeviceSize } from "./types";

export function PreviewFrame({
  url,
  label,
  startingLabel,
}: {
  url: string | null;
  device: DeviceSize;
  label: string;
  selecting: boolean;
  startingLabel: string;
  errorLabel: string;
  detailsLabel: string;
  onPicked: (label: string) => void;
}) {
  return (
    <View style={styles.frame} testID="studio-preview">
      <Text style={styles.label}>{label}</Text>
      <Text style={styles.url}>{url ?? startingLabel}</Text>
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
  label: { color: theme.colors.foreground, fontSize: 16 },
  url: { color: theme.colors.foreground, fontSize: 16 },
}));
