import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";

import { Switch } from "@/components/ui/switch";
import { EditingTextInput } from "@/components/ui/text-input";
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

function readWorker(value: unknown): {
  enabled: boolean;
  frontUrl: string;
  token: string;
  modelMessage: string;
} {
  if (!value || typeof value !== "object") {
    return { enabled: false, frontUrl: "http://127.0.0.1:8787", token: "", modelMessage: "" };
  }
  const modelReady = "modelReady" in value && value.modelReady === true;
  const modelMessage =
    !modelReady && "modelMessage" in value && typeof value.modelMessage === "string"
      ? value.modelMessage
      : "";
  return {
    enabled: "enabled" in value && value.enabled === true,
    frontUrl:
      "frontUrl" in value && typeof value.frontUrl === "string"
        ? value.frontUrl
        : "http://127.0.0.1:8787",
    token: "token" in value && typeof value.token === "string" ? value.token : "",
    modelMessage,
  };
}

/** Factory settings. Headings name the group; the value sits underneath. */
export function FactorySettings() {
  const { t } = useTranslation();
  const [sentence, setSentence] = useState("");
  const [keep, setKeep] = useState(false);
  const [workerOn, setWorkerOn] = useState(false);
  const [frontUrl, setFrontUrl] = useState("http://127.0.0.1:8787");
  const [token, setToken] = useState("");
  const [workerReady, setWorkerReady] = useState(false);
  const [modelMessage, setModelMessage] = useState("");

  useEffect(() => {
    void studioInvoke("studio_detect")
      .then((value) => setSentence(readSentence(value)))
      .catch(() => undefined);
    void studioInvoke("studio_login_state")
      .then((value) => setKeep(readLogin(value)))
      .catch(() => undefined);
    void studioInvoke("studio_clonefactory_state")
      .then((value) => {
        const next = readWorker(value);
        setWorkerOn(next.enabled);
        setFrontUrl(next.frontUrl);
        setToken(next.token);
        setModelMessage(next.modelMessage);
        setWorkerReady(true);
        return next;
      })
      .catch(() => undefined);
  }, []);

  const toggleKeep = useCallback((enabled: boolean) => {
    setKeep(enabled);
    void studioInvoke("studio_login_item", { enabled });
  }, []);

  const saveWorker = useCallback((enabled: boolean, url: string, pairing: string) => {
    void studioInvoke("studio_clonefactory_save", {
      enabled,
      frontUrl: url,
      token: pairing,
    });
  }, []);

  const toggleWorker = useCallback(
    (enabled: boolean) => {
      setWorkerOn(enabled);
      saveWorker(enabled, frontUrl, token);
    },
    [frontUrl, saveWorker, token],
  );

  const saveFront = useCallback(() => {
    saveWorker(workerOn, frontUrl, token);
  }, [frontUrl, saveWorker, token, workerOn]);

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
      <SettingsSection title={t("studio.cloneFactoryWorker")}>
        <View style={settingsStyles.card}>
          <View style={settingsStyles.row}>
            <View style={settingsStyles.rowContent}>
              <Text style={settingsStyles.rowTitle}>
                {workerOn ? t("studio.cloneFactoryOn") : t("studio.cloneFactoryOff")}
              </Text>
              <Text style={settingsStyles.rowHint}>{t("studio.cloneFactoryHelp")}</Text>
              {modelMessage ? (
                <Text style={settingsStyles.rowHint} testID="factory-clonefactory-model">
                  {modelMessage}
                </Text>
              ) : null}
            </View>
            <Switch
              value={workerOn}
              onValueChange={toggleWorker}
              accessibilityLabel={t("studio.cloneFactoryWorker")}
              testID="factory-clonefactory-worker"
            />
          </View>
          <View style={[settingsStyles.row, settingsStyles.rowBorder]}>
            <View style={settingsStyles.rowContent}>
              <Text style={settingsStyles.rowTitle}>{t("studio.cloneFactoryFront")}</Text>
              <EditingTextInput
                key={`front-${workerReady ? frontUrl : "loading"}`}
                initialValue={frontUrl}
                onChangeText={setFrontUrl}
                onBlur={saveFront}
                accessibilityLabel={t("studio.cloneFactoryFront")}
                testID="factory-clonefactory-front"
              />
            </View>
          </View>
          <View style={[settingsStyles.row, settingsStyles.rowBorder]}>
            <View style={settingsStyles.rowContent}>
              <Text style={settingsStyles.rowTitle}>{t("studio.cloneFactoryToken")}</Text>
              <EditingTextInput
                key={`token-${workerReady ? "ready" : "loading"}`}
                initialValue={token}
                onChangeText={setToken}
                onBlur={saveFront}
                accessibilityLabel={t("studio.cloneFactoryToken")}
                testID="factory-clonefactory-token"
              />
            </View>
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
