import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { Button } from "@/components/ui/button";

export function SitePane({
  url,
  label,
  chromeLabel,
  onChrome,
}: {
  url: string;
  label: string;
  backLabel: string;
  reloadLabel: string;
  chromeLabel: string;
  popLabel: string;
  failedLabel: string;
  onChrome: () => void;
}) {
  return (
    <View style={styles.pane} testID="clone-site-pane">
      <Text style={styles.label}>{label}</Text>
      <Text style={styles.url}>{url}</Text>
      <Button variant="secondary" onPress={onChrome} testID="clone-pane-chrome">
        {chromeLabel}
      </Button>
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
  label: { color: theme.colors.foreground, fontSize: theme.fontSize.base },
  url: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
}));
