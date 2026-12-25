import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

/** Four dots. The active stage is filled. A failed stage shows an exclamation. */
export function AssemblyLine({
  steps,
  active,
  failed,
  complete,
  outcome,
}: {
  steps: string[];
  active: number;
  failed?: boolean;
  complete?: boolean;
  outcome: string;
}) {
  return (
    <View style={styles.line} testID="studio-line">
      <View style={styles.steps}>
        {steps.map((step, index) => {
          const on = complete || index === active;
          return (
            <View key={step} style={styles.step}>
              <View style={on ? styles.dotOn : styles.dot}>
                {failed && index === active ? <Text style={styles.bang}>!</Text> : null}
              </View>
              <Text style={on ? styles.active : styles.label}>{step}</Text>
            </View>
          );
        })}
      </View>
      <Text style={styles.outcome}>{outcome}</Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  line: { gap: theme.spacing[3], maxWidth: 400 },
  steps: { gap: theme.spacing[2] },
  step: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  dot: {
    width: 12,
    height: 12,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: theme.colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  dotOn: {
    width: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: theme.colors.factoryAccent,
    alignItems: "center",
    justifyContent: "center",
  },
  bang: { color: theme.colors.factoryAccentForeground, fontSize: 11 },
  label: { color: theme.colors.foregroundMuted, fontSize: 15 },
  active: { color: theme.colors.foreground, fontSize: 16, fontWeight: theme.fontWeight.semibold },
  outcome: { color: theme.colors.foreground, fontSize: 16 },
}));
