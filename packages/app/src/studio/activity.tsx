import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { Button } from "@/components/ui/button";
import type { LineRun } from "@/clone/preview";

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Plain-language factory events. The raw log stays collapsed. */
export function ActivityDrawer({
  run,
  progress,
  error,
  bottleneck,
  stages,
}: {
  run: LineRun | null;
  progress: string | null;
  error: string | null;
  bottleneck?: string | null;
  stages?: { stage: string; elapsedMs: number }[];
}) {
  const { t } = useTranslation();
  const [raw, setRaw] = useState(false);
  const toggle = useCallback(() => setRaw((open) => !open), []);
  const events: string[] = [];
  if (run) {
    events.push(t("studio.openedSite", { host: hostOf(run.url) }));
    if (run.checkpoint === "blocked" || run.checkpoint === "login") {
      events.push(t("studio.waitingYou"));
    }
    if (run.pages.length > 0) {
      events.push(t("studio.capturedPages", { count: run.pages.length }));
    }
    if (run.design) events.push(t("studio.designReady"));
    if (run.stage === "build" || run.stage === "verify") events.push(t("studio.buildingNow"));
    if (run.stage === "done") events.push(t("studio.appReady"));
  }
  if (progress) events.push(progress);
  if (bottleneck) events.push(bottleneck);
  for (const stage of stages ?? []) {
    events.push(`${stage.stage} · ${Math.max(1, Math.round(stage.elapsedMs / 1000))}s`);
  }
  if (events.length === 0) events.push(t("studio.noActivity"));
  const log = [run?.pause, run?.report, run?.error, error].filter((item): item is string =>
    Boolean(item),
  );

  return (
    <View style={styles.drawer} testID="studio-activity-drawer">
      {events.map((event) => (
        <Text key={event} style={styles.event}>
          {event}
        </Text>
      ))}
      <Button variant="secondary" size="sm" onPress={toggle} testID="studio-raw-log">
        {raw ? t("studio.hideLog") : t("studio.showLog")}
      </Button>
      {raw
        ? log.map((line) => (
            <Text key={line} style={styles.log}>
              {line}
            </Text>
          ))
        : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  drawer: {
    gap: theme.spacing[2],
    padding: theme.spacing[3],
    backgroundColor: theme.colors.surface1,
    borderRadius: theme.borderRadius.lg,
  },
  event: { color: theme.colors.foreground, fontSize: 16 },
  log: { color: theme.colors.foreground, fontSize: 15 },
}));
