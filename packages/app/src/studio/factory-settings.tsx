import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";

import { Switch } from "@/components/ui/switch";
import { SettingsSection } from "@/screens/settings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { studioInvoke } from "./client";
import { TeamSettings } from "./team-settings";

function readSentence(value: unknown): string {
  if (!value || typeof value !== "object" || !("detection" in value)) return "";
  const detection = value.detection;
  if (!detection || typeof detection !== "object" || !("sentence" in detection)) return "";
  return typeof detection.sentence === "string" ? detection.sentence : "";
}

function readLogin(value: unknown): boolean {
  return Boolean(value && typeof value === "object" && "openAtLogin" in value && value.openAtLogin);
}

/** Factory settings. Headings name the group; the value sits underneath. */
export function FactorySettings() {
  const { t } = useTranslation();
  const [sentence, setSentence] = useState("");
  const [keep, setKeep] = useState(false);

  useEffect(() => {
    void studioInvoke("studio_detect")
      .then((value) => setSentence(readSentence(value)))
      .catch(() => undefined);
    void studioInvoke("studio_login_state")
      .then((value) => setKeep(readLogin(value)))
      .catch(() => undefined);
  }, []);

  const toggleKeep = useCallback((enabled: boolean) => {
    setKeep(enabled);
    void studioInvoke("studio_login_item", { enabled });
  }, []);

  return (
    <View testID="factory-settings">
      <SettingsSection title={t("studio.agentModel")}>
        <View style={settingsStyles.card}>
          <View style={settingsStyles.row}>
            <View style={settingsStyles.rowContent}>
              <Text style={settingsStyles.rowTitle} testID="factory-settings-default">
                {sentence || t("studio.looking")}
              </Text>
            </View>
          </View>
        </View>
      </SettingsSection>
      <SettingsSection title={t("studio.appsLive")}>
        <View style={settingsStyles.card}>
          <View style={settingsStyles.row}>
            <View style={settingsStyles.rowContent}>
              <Text style={settingsStyles.rowTitle}>~/KalFactory/apps</Text>
            </View>
          </View>
        </View>
      </SettingsSection>
      <SettingsSection title={t("studio.keepApps")}>
        <View style={settingsStyles.card}>
          <View style={settingsStyles.row}>
            <View style={settingsStyles.rowContent}>
              <Text style={settingsStyles.rowTitle}>
                {keep ? t("studio.keepOn") : t("studio.keepOff")}
              </Text>
            </View>
            <Switch
              value={keep}
              onValueChange={toggleKeep}
              accessibilityLabel={t("studio.keepApps")}
              testID="factory-keep-running"
            />
          </View>
        </View>
      </SettingsSection>
      <SettingsSection title={t("studio.sources")}>
        <View style={settingsStyles.card}>
          <View style={settingsStyles.row}>
            <View style={settingsStyles.rowContent}>
              <Text style={settingsStyles.rowHint}>{t("studio.sourcesHelp")}</Text>
            </View>
          </View>
        </View>
      </SettingsSection>
      <TeamSettings />
    </View>
  );
}
