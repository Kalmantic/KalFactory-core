import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { Button } from "@/components/ui/button";
import { SitePane } from "@/clone/site-pane";
import type { LineRun } from "@/clone/preview";
import { DesignPick } from "./rows";

export function CloneStep({
  run,
  busy,
  onContinue,
  onPick,
}: {
  run: LineRun;
  busy: boolean;
  onContinue: () => void;
  onPick: (id: string) => void;
}) {
  const { t } = useTranslation();
  const checkpoint = run.checkpoint;
  const showSite = checkpoint === "login" || checkpoint === "blocked";
  const picks = run.design && run.design.selectedId === null ? run.design.options : [];
  return (
    <View style={styles.step} testID="clone-step">
      {run.pause ? <Text style={styles.note}>{run.pause}</Text> : null}
      {showSite ? <SitePane url={run.url} label={t("studio.sitePanel")} /> : null}
      {checkpoint === "login" ? (
        <Button variant="default" onPress={onContinue} disabled={busy} testID="clone-signed-in">
          {t("studio.signedIn")}
        </Button>
      ) : null}
      {checkpoint === "blocked" ? (
        <Button variant="default" onPress={onContinue} disabled={busy} testID="clone-try-again">
          {t("studio.tryAgain")}
        </Button>
      ) : null}
      {picks.map((option) => (
        <DesignPick key={option.id} option={option} onPick={onPick} />
      ))}
      {run.design?.selectedId && checkpoint === "design" ? (
        <Button variant="default" onPress={onContinue} disabled={busy} testID="clone-build">
          {t("studio.buildClone")}
        </Button>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  step: { gap: theme.spacing[2], maxWidth: 880 },
  note: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
