import { useEffect } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import type { DeviceSize } from "./types";

const FRAME_STYLE = {
  desktop: { width: "100%", height: "100%", border: "0" },
  tablet: { width: "768px", height: "100%", border: "0" },
  phone: { width: "390px", height: "100%", border: "0" },
} as const;

export function PreviewFrame({
  url,
  device,
  label,
  selecting,
  onPicked,
}: {
  url: string | null;
  device: DeviceSize;
  label: string;
  selecting: boolean;
  onPicked: (label: string) => void;
}) {
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      const data: unknown = event.data;
      if (!data || typeof data !== "object" || !("type" in data)) return;
      if (data.type !== "kalfactory-picked") return;
      if (!("label" in data) || typeof data.label !== "string") return;
      onPicked(data.label);
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [onPicked]);

  useEffect(() => {
    if (!selecting) return;
    const frame = document.querySelector("iframe[data-studio-preview]");
    if (!(frame instanceof HTMLIFrameElement)) return;
    frame.contentWindow?.postMessage("kalfactory-select", "*");
  }, [selecting]);

  return (
    <View style={device === "desktop" ? styles.frame : styles.narrow} testID="studio-preview">
      {url ? (
        <iframe
          title={label}
          src={url}
          data-studio-preview="true"
          sandbox="allow-scripts"
          style={FRAME_STYLE[device]}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  frame: {
    flex: 1,
    backgroundColor: theme.colors.surface1,
    minHeight: 420,
  },
  narrow: {
    flex: 1,
    alignItems: "center",
    backgroundColor: theme.colors.surface1,
    minHeight: 420,
  },
}));
