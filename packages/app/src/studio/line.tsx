import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

/** The four factory steps. The active one is the only highlighted label. */
export function AssemblyLine({
  steps,
  active,
  outcome,
  bottleneck,
}: {
  steps: string[];
  active: number;
  outcome: string;
  bottleneck?: string | null;
}) {
  return (
    <View style={styles.line} testID="studio-line">
      <View style={styles.steps}>
        {steps.map((step, index) => (
          <Text key={step} style={index === active ? styles.active : styles.step}>
            {step}
          </Text>
        ))}
      </View>
      <Text style={styles.outcome}>{outcome}</Text>
      {bottleneck ? (
        <Text style={styles.outcome} testID="studio-bottleneck">
          {bottleneck}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  line: { gap: theme.spacing[3], maxWidth: 420 },
  steps: { gap: theme.spacing[2] },
  step: { color: theme.colors.foreground, fontSize: 16 },
  active: {
    color: theme.colors.foreground,
    fontSize: 18,
    fontWeight: theme.fontWeight.semibold,
  },
  outcome: { color: theme.colors.foreground, fontSize: 16 },
}));
