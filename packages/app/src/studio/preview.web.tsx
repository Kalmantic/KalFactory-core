import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { Button } from "@/components/ui/button";
import { studioInvoke } from "./client";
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
  startingLabel,
  errorLabel,
  detailsLabel,
  onPicked,
}: {
  url: string | null;
  device: DeviceSize;
  label: string;
  selecting: boolean;
  startingLabel: string;
  errorLabel: string;
  detailsLabel: string;
  onPicked: (label: string) => void;
}) {
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [details, setDetails] = useState(false);
  const toggleDetails = useCallback(() => setDetails((open) => !open), []);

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

  useEffect(() => {
    if (!url) return;
    let stopped = false;
    setReady(false);
    setFailed(false);
    const tick = () => {
      void studioInvoke("studio_preview", { url })
        .then((value) => {
          if (stopped || !value || typeof value !== "object") return;
          if ("failed" in value && value.failed === true) setFailed(true);
          if ("ready" in value && value.ready === true) setReady(true);
          return null;
        })
        .catch(() => undefined);
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [url]);

  if (failed) {
    return (
      <View style={styles.frame} testID="studio-preview-error">
        <Text style={styles.body}>{errorLabel}</Text>
        <Button variant="secondary" size="sm" onPress={toggleDetails}>
          {detailsLabel}
        </Button>
        {details && url ? <Text style={styles.body}>{url}</Text> : null}
      </View>
    );
  }

  return (
    <View style={device === "desktop" ? styles.frame : styles.narrow} testID="studio-preview">
      {!ready ? <Text style={styles.body}>{startingLabel}</Text> : null}
      {url && ready ? (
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
    padding: theme.spacing[4],
    gap: theme.spacing[2],
  },
  narrow: {
    flex: 1,
    alignItems: "center",
    backgroundColor: theme.colors.surface1,
    minHeight: 420,
  },
  body: { color: theme.colors.foreground, fontSize: 16 },
}));
