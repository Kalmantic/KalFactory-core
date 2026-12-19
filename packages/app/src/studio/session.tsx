import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import * as Clipboard from "expo-clipboard";

import { Button } from "@/components/ui/button";
import { EditingTextInput } from "@/components/ui/text-input";
import { studioInvoke } from "./client";
import { FactoryComposer } from "./composer";
import { PreviewFrame } from "./preview";
import { DeviceButton, VersionRow } from "./rows";
import type { DeviceSize, StudioApp } from "./types";

function ago(at: number): string {
  const minutes = Math.max(0, Math.round((Date.now() - at) / 60000));
  if (minutes < 1) return "just now";
  return `${minutes}m ago`;
}

export function StudioSession({
  app,
  change,
  changeKey,
  device,
  selecting,
  busy,
  onChange,
  onIterate,
  onRevert,
  onDevice,
  onSelect,
  onPicked,
  onRename,
}: {
  app: StudioApp;
  change: string;
  changeKey: string;
  device: DeviceSize;
  selecting: boolean;
  busy: boolean;
  onChange: (value: string) => void;
  onIterate: () => void;
  onRevert: (sha: string) => void;
  onDevice: (device: DeviceSize) => void;
  onSelect: () => void;
  onPicked: (label: string) => void;
  onRename: (title: string) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(app.title);
  const copyUrl = useCallback(() => {
    if (app.url) void Clipboard.setStringAsync(app.url);
  }, [app.url]);
  const openEditor = useCallback(() => {
    void studioInvoke("studio_open", { name: app.name });
  }, [app.name]);
  const keepRunning = useCallback(() => {
    void studioInvoke("studio_login_item", { enabled: true });
  }, []);
  const saveTitle = useCallback(() => {
    if (draft.trim()) onRename(draft.trim());
  }, [draft, onRename]);

  return (
    <View style={styles.split} testID="studio-done">
      <View style={styles.left}>
        <EditingTextInput
          initialValue={app.title}
          onChangeText={setDraft}
          onSubmitEditing={saveTitle}
          style={styles.title}
          testID="studio-title-edit"
        />
        {app.url ? (
          <Text style={styles.body} testID="studio-localhost">
            {app.url}
          </Text>
        ) : null}
        <Text style={styles.body}>{app.progress || t("studio.teamNotes")}</Text>
        <Pressable
          onPress={keepRunning}
          style={styles.chip}
          testID="studio-login-item"
          accessibilityRole="button"
        >
          <Text style={styles.body}>{t("studio.keepRunning")}</Text>
        </Pressable>
        {app.versions.map((version, index) => (
          <VersionRow
            key={version.id}
            version={version}
            label={`v${app.versions.length - index} · ${version.message} · ${ago(version.at)}`}
            currentLabel={version.current ? t("studio.currentVersion") : null}
            revertLabel={t("studio.revert")}
            onRevert={onRevert}
          />
        ))}
        <View style={styles.dock}>
          <FactoryComposer
            fieldKey={changeKey}
            placeholder={t("studio.whatChange")}
            action={t("studio.iterate")}
            busy={busy}
            testID="studio-change"
            onChange={onChange}
            onSend={onIterate}
            onSpeak={onChange}
          />
        </View>
        <Text style={styles.hidden}>{change}</Text>
      </View>
      <View style={styles.preview}>
        <View style={styles.toolbar}>
          <View style={styles.segment} testID="studio-devices">
            <DeviceButton
              device="desktop"
              label={t("studio.desktop")}
              selected={device === "desktop"}
              onChoose={onDevice}
            />
            <DeviceButton
              device="tablet"
              label={t("studio.tablet")}
              selected={device === "tablet"}
              onChoose={onDevice}
            />
            <DeviceButton
              device="phone"
              label={t("studio.phone")}
              selected={device === "phone"}
              onChoose={onDevice}
            />
          </View>
          <Button variant="secondary" size="sm" onPress={onSelect} testID="studio-select">
            {t("studio.select")}
          </Button>
          <Button variant="secondary" size="sm" onPress={copyUrl} testID="studio-copy-url">
            {t("studio.copyUrl")}
          </Button>
          <Button variant="secondary" size="sm" onPress={openEditor} testID="studio-open-editor">
            {t("studio.openEditor")}
          </Button>
        </View>
        <PreviewFrame
          url={app.url}
          device={device}
          label={t("studio.preview")}
          selecting={selecting}
          startingLabel={t("studio.startingApp")}
          errorLabel={t("studio.appError")}
          detailsLabel={t("studio.showDetails")}
          onPicked={onPicked}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  split: { flex: 1, flexDirection: "row", gap: theme.spacing[4], minHeight: 560 },
  left: { width: 400, gap: theme.spacing[3], minHeight: 560 },
  preview: { flex: 1, gap: theme.spacing[2] },
  toolbar: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2], alignItems: "center" },
  segment: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    padding: theme.spacing[1],
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface1,
  },
  title: { color: theme.colors.foreground, fontSize: 30 },
  body: { color: theme.colors.foreground, fontSize: 16 },
  hidden: { display: "none" },
  dock: { marginTop: "auto" },
  chip: {
    alignSelf: "flex-start",
    paddingVertical: theme.spacing[1],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface1,
  },
}));
