import { createElement, useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

const PARTITION = "persist:kalfactory-clone";

interface Guest extends HTMLElement {
  reload: () => void;
}

/** The clone site stays in the window. A destroyed guest is created again. */
export function SitePane({ url, label }: { url: string; label: string }) {
  const host = useRef<View>(null);
  const [generation, setGeneration] = useState(0);
  const recreate = useCallback(() => setGeneration((value) => value + 1), []);

  useEffect(() => {
    const node = host.current as unknown as HTMLElement | null;
    if (!node) return;
    const guest = document.createElement("webview") as Guest;
    guest.setAttribute("partition", PARTITION);
    guest.setAttribute("src", url);
    guest.setAttribute("data-clone-site", "true");
    guest.style.width = "100%";
    guest.style.height = "100%";
    const onGone = () => recreate();
    guest.addEventListener("destroyed", onGone);
    guest.addEventListener("crashed", onGone);
    node.appendChild(guest);
    return () => {
      guest.removeEventListener("destroyed", onGone);
      guest.removeEventListener("crashed", onGone);
      if (guest.parentNode === node) node.removeChild(guest);
    };
  }, [generation, recreate, url]);

  return (
    <View style={styles.pane} testID="clone-site-pane">
      <Text style={styles.label}>{label}</Text>
      <View ref={host} style={styles.guest} />
      {createElement("span", { hidden: true }, String(generation))}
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
  guest: { flex: 1, minHeight: 280 },
  label: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
}));
