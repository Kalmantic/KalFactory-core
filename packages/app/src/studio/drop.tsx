import { Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";

export function DropHint({ label }: { label: string; onDrop: (note: string) => void }) {
  return <Text style={styles.note}>{label}</Text>;
}

const styles = StyleSheet.create((theme) => ({
  note: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
