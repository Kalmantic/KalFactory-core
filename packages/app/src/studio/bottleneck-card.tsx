import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

/** The current hold-up, in one card. */
export function BottleneckCard({ line }: { line: string }) {
  return (
    <View style={styles.card} testID="studio-bottleneck">
      <Text style={styles.body}>{line}</Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: {
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.factoryPanel,
  },
  body: { color: theme.colors.foreground, fontSize: 15 },
}));
