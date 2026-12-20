import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { Settings } from "lucide-react-native";

import type { Theme } from "@/styles/theme";
import { studioInvoke } from "./client";

interface ListedApp {
  name: string;
  title: string;
  url: string | null;
  tag: string | null;
}

const ThemedSettings = withUnistyles(Settings);
const gearColor = (theme: Theme) => ({ color: theme.colors.foreground });

function readApps(value: unknown): ListedApp[] {
  if (!value || typeof value !== "object" || !("apps" in value) || !Array.isArray(value.apps)) {
    return [];
  }
  return value.apps.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    if (!("name" in item) || typeof item.name !== "string") return [];
    const title = "title" in item && typeof item.title === "string" ? item.title : item.name;
    const url = "url" in item && typeof item.url === "string" ? item.url : null;
    const tag = "tag" in item && typeof item.tag === "string" ? item.tag : null;
    return [{ name: item.name, title, url, tag }];
  });
}

function portOf(url: string | null): string {
  if (!url) return "";
  try {
    const port = new URL(url).port;
    return port ? `localhost:${port}` : url;
  } catch {
    return url;
  }
}

/** The factory sidebar: running apps, and Settings at the bottom. */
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

  const openApp = useCallback(
    (name: string) => {
      void studioInvoke("studio_show", { name }).then(() => {
        window.dispatchEvent(new CustomEvent("kalfactory-show", { detail: name }));
        onHome();
        return null;
      });
    },
    [onHome],
  );

  return (
    <View style={styles.nav} testID="factory-apps-nav">
      <Text style={styles.label}>{t("studio.apps")}</Text>
      {apps.length === 0 ? <Text style={styles.meta}>{t("studio.noApps")}</Text> : null}
      {apps.map((app) => (
        <AppRow key={app.name} app={app} onOpen={openApp} />
      ))}
      <Pressable
        onPress={onSettings}
        style={styles.settings}
        testID="factory-nav-settings"
        accessibilityRole="button"
      >
        <ThemedSettings size={18} uniProps={gearColor} />
        <Text style={styles.body}>{t("studio.settings")}</Text>
      </Pressable>
    </View>
  );
}

function AppRow({ app, onOpen }: { app: ListedApp; onOpen: (name: string) => void }) {
  const press = useCallback(() => onOpen(app.name), [app.name, onOpen]);
  const port = portOf(app.url);
  return (
    <Pressable onPress={press} style={styles.row} testID={`factory-app-${app.name}`}>
      <View style={app.url ? styles.dotOn : styles.dotOff} />
      <View style={styles.copy}>
        <Text style={styles.body}>{app.title}</Text>
        {app.tag ? <Text style={styles.meta}>{app.tag}</Text> : null}
        {port ? <Text style={styles.meta}>{port}</Text> : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create((theme) => ({
  nav: {
    flex: 1,
    gap: theme.spacing[3],
    padding: theme.spacing[4],
    backgroundColor: theme.colors.factoryPanel,
  },
  label: {
    color: theme.colors.foreground,
    fontSize: 13,
    letterSpacing: 1.2,
    fontWeight: theme.fontWeight.medium,
  },
  row: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  copy: { flex: 1, gap: 2 },
  body: { color: theme.colors.foreground, fontSize: 15 },
  meta: { color: theme.colors.foregroundMuted, fontSize: 13 },
  dotOn: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: theme.colors.success,
  },
  dotOff: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: theme.colors.border,
  },
  settings: {
    marginTop: "auto",
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[2],
  },
}));
