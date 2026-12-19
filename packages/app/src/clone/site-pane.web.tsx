import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

const FRAME = { width: "100%", height: "100%", border: "0" } as const;

/** In-page site panel. A destroyed frame remounts instead of leaving a dead view. */
export function SitePane({ url, label }: { url: string; label: string }) {
  const [generation, setGeneration] = useState(0);
  const reopen = useCallback(() => setGeneration((value) => value + 1), []);
  return (
    <View style={styles.pane} testID="clone-site-pane">
      <Text style={styles.label}>{label}</Text>
      <iframe
        key={generation}
        title={label}
        src={url}
        sandbox="allow-scripts allow-forms"
        style={FRAME}
        onError={reopen}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  pane: {
    minHeight: 320,
    height: 360,
    backgroundColor: theme.colors.surface1,
    gap: theme.spacing[2],
  },
  label: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
}));
