import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

export function SitePane({ url, label }: { url: string; label: string }) {
  return (
    <View style={styles.pane} testID="clone-site-pane">
      <Text style={styles.label}>{label}</Text>
      <Text style={styles.url}>{url}</Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  pane: {
    minHeight: 280,
    padding: theme.spacing[3],
    backgroundColor: theme.colors.surface1,
    gap: theme.spacing[2],
  },
  label: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  url: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
