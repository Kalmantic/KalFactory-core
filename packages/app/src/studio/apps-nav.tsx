import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { Button } from "@/components/ui/button";
import { studioInvoke } from "./client";

interface ListedApp {
  name: string;
  title: string;
  url: string | null;
}

function readApps(value: unknown): ListedApp[] {
  if (!value || typeof value !== "object" || !("apps" in value) || !Array.isArray(value.apps)) {
    return [];
  }
  return value.apps.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    if (!("name" in item) || typeof item.name !== "string") return [];
    const title = "title" in item && typeof item.title === "string" ? item.title : item.name;
    const url = "url" in item && typeof item.url === "string" ? item.url : null;
    return [{ name: item.name, title, url }];
  });
}

/** The factory sidebar: the apps that are running, and Settings. */
export function FactoryAppsNav({
  onHome,
  onSettings,
}: {
  onHome: () => void;
  onSettings: () => void;
}) {
  const { t } = useTranslation();
  const [apps, setApps] = useState<ListedApp[]>([]);

  useEffect(() => {
    const load = () => {
      void studioInvoke("studio_list")
        .then((value) => setApps(readApps(value)))
        .catch(() => undefined);
    };
    load();
    const timer = setInterval(load, 4000);
    return () => clearInterval(timer);
  }, []);

  return (
    <View style={styles.nav} testID="factory-apps-nav">
      <Text style={styles.label}>{t("studio.apps")}</Text>
      {apps.length === 0 ? <Text style={styles.body}>{t("studio.noApps")}</Text> : null}
      {apps.map((app) => (
        <Text key={app.name} style={styles.body}>
          {app.title}
          {app.url ? ` · ${app.url}` : ""}
        </Text>
      ))}
      <View style={styles.footer}>
        <Button variant="secondary" onPress={onHome} testID="factory-nav-apps">
          {t("studio.apps")}
        </Button>
        <Button variant="secondary" onPress={onSettings} testID="factory-nav-settings">
          {t("studio.settings")}
        </Button>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  nav: { flex: 1, gap: theme.spacing[2], padding: theme.spacing[3] },
  label: { color: theme.colors.foreground, fontSize: 16 },
  body: { color: theme.colors.foreground, fontSize: 15 },
  footer: { marginTop: "auto", gap: theme.spacing[2] },
}));
