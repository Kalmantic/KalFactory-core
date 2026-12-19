import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { Button } from "@/components/ui/button";
import { studioInvoke } from "./client";
import { TeamSettings } from "./team-settings";

/** Factory settings. The old editor controls stay under Advanced. */
export function FactorySettings() {
  const { t } = useTranslation();
  const [sentence, setSentence] = useState("");
  const [keep, setKeep] = useState(false);

  useEffect(() => {
    void studioInvoke("studio_detect")
      .then((value) => {
        if (!value || typeof value !== "object" || !("detection" in value)) return;
        const detection = value.detection;
        if (detection && typeof detection === "object" && "sentence" in detection) {
          if (typeof detection.sentence === "string") setSentence(detection.sentence);
        }
        return null;
      })
      .catch(() => undefined);
  }, []);

  const toggleKeep = useCallback(() => {
    const next = !keep;
    setKeep(next);
    void studioInvoke("studio_login_item", { enabled: next });
  }, [keep]);

  return (
    <View style={styles.page} testID="factory-settings">
      <Text style={styles.headline}>{t("studio.settingsFactory")}</Text>
      <Text style={styles.label}>{t("studio.agentModel")}</Text>
      <Text style={styles.body} testID="factory-settings-default">
        {sentence || t("studio.looking")}
      </Text>
      <Text style={styles.label}>{t("studio.appsLive")}</Text>
      <Text style={styles.body}>~/KalFactory/apps</Text>
      <Text style={styles.label}>{t("studio.keepApps")}</Text>
      <View style={styles.actions}>
        <Button variant="secondary" onPress={toggleKeep} testID="factory-keep-running">
          {keep ? t("studio.keepOn") : t("studio.keepOff")}
        </Button>
      </View>
      <Text style={styles.label}>{t("studio.sources")}</Text>
      <Text style={styles.body}>{t("studio.sourcesHelp")}</Text>
      <TeamSettings />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: { gap: theme.spacing[3], padding: theme.spacing[4] },
  headline: { color: theme.colors.foreground, fontSize: 28 },
  label: { color: theme.colors.foreground, fontSize: 16 },
  body: { color: theme.colors.foreground, fontSize: 16 },
  actions: { alignItems: "flex-start" },
}));
