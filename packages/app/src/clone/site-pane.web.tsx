import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { Button } from "@/components/ui/button";

const FRAME = { width: "100%", height: "100%", border: "0" } as const;

/** Browser preview of the site. The packaged app uses the window browser instead. */
export function SitePane({
  url,
  label,
  backLabel,
  reloadLabel,
  chromeLabel,
  popLabel,
  failedLabel,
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
  const [generation, setGeneration] = useState(0);
  const reopen = useCallback(() => setGeneration((value) => value + 1), []);
  const reload = useCallback(() => setGeneration((value) => value + 1), []);
  return (
    <View style={styles.pane} testID="clone-site-pane">
      <View style={styles.toolbar}>
        <Button variant="secondary" size="sm" onPress={reload} testID="clone-pane-reload">
          {reloadLabel}
        </Button>
        <Text style={styles.url} numberOfLines={1}>
          {url}
        </Text>
        <Button variant="secondary" size="sm" onPress={onChrome} testID="clone-pane-chrome">
          {chromeLabel}
        </Button>
      </View>
      <Text style={styles.label}>{label}</Text>
      <Text style={styles.hidden}>{backLabel}</Text>
      <Text style={styles.hidden}>{popLabel}</Text>
      <Text style={styles.hidden}>{failedLabel}</Text>
      <iframe
        key={generation}
        title={label}
        src={url}
        sandbox="allow-scripts allow-forms allow-popups"
        style={FRAME}
        onError={reopen}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  pane: { flex: 1, minHeight: 420, gap: theme.spacing[2] },
  toolbar: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  url: { flex: 1, color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  label: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  hidden: { display: "none" },
}));
