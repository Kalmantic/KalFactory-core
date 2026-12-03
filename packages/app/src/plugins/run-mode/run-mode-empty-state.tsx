import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { RunMode } from "./run-mode";

const DISPLAY_FONT = { pdisplay: "true" };

/**
 * What a message in this chat starts, said before the user types one. A mode
 * is a different invitation, so the empty conversation follows it.
 */
export function RunModeEmptyState({ mode }: { mode: RunMode }) {
  const { t } = useTranslation();
  return (
    <View style={styles.container} testID={`run-mode-empty-state-${mode}`}>
      <Text style={styles.title} dataSet={DISPLAY_FONT}>
        {t(`runModes.empty.${mode}.title`)}
      </Text>
      <Text style={styles.detail}>{t(`runModes.empty.${mode}.detail`)}</Text>
      <Text style={styles.path}>{t(`runModes.empty.${mode}.path`)}</Text>
    </View>
  );
}

/** The composer's placeholder for a run mode, or the composer's own default for Agent. */
export function useRunModePlaceholder(mode: RunMode): string | undefined {
  const { t } = useTranslation();
  if (mode === "agent") return undefined;
  return t(`runModes.placeholders.${mode}`);
}

const styles = StyleSheet.create((theme) => ({
  container: {
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[6],
  },
  title: {
    fontFamily: theme.fontFamily.display,
    fontSize: theme.fontSize["2xl"],
    fontWeight: theme.fontWeight.normal,
    color: theme.colors.foreground,
    textAlign: "center",
  },
  detail: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foregroundMuted,
    textAlign: "center",
  },
  path: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    textAlign: "center",
  },
}));
