import { Pressable, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

/**
 * A short empty block on the content rail: one cause, one detail, one next action.
 * The action stays secondary. Creation tasks use a primary button at the call site.
 */
export function CauseEmpty({
  title,
  detail,
  actionLabel,
  onAction,
  pending = false,
  pendingLabel,
  testID,
}: {
  title: string;
  detail: string;
  actionLabel: string;
  onAction: () => void;
  pending?: boolean;
  pendingLabel?: string;
  testID?: string;
}) {
  const label = pending ? (pendingLabel ?? actionLabel) : actionLabel;
  return (
    <View style={styles.container} testID={testID}>
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.detail}>{detail}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        disabled={pending}
        onPress={onAction}
      >
        <Text style={styles.action}>{label}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    alignItems: "flex-start",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[4],
    paddingHorizontal: theme.spacing[4],
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  detail: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  action: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
}));
