import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import * as Clipboard from "expo-clipboard";

import { Button } from "@/components/ui/button";
import { EditingTextInput } from "@/components/ui/text-input";
import { studioInvoke } from "./client";
import { PreviewFrame } from "./preview";
import { DeviceButton, VersionRow } from "./rows";
import { Thumb } from "./thumb";
import type { DeviceSize, StudioApp } from "./types";

export function StudioSession({
  app,
  change,
  changeKey,
  device,
  selecting,
  compare,
  busy,
  onChange,
  onIterate,
  onRevert,
  onDevice,
  onSelect,
  onPicked,
  onCompare,
}: {
  app: StudioApp;
  change: string;
  changeKey: string;
  device: DeviceSize;
  selecting: boolean;
  compare: boolean;
  busy: boolean;
  onChange: (value: string) => void;
  onIterate: () => void;
  onRevert: (sha: string) => void;
  onDevice: (device: DeviceSize) => void;
  onSelect: () => void;
  onPicked: (label: string) => void;
  onCompare: () => void;
}) {
  const { t } = useTranslation();
  const previous = app.versions[1]?.thumbnail ?? null;
  const copyUrl = useCallback(() => {
    if (app.url) void Clipboard.setStringAsync(app.url);
  }, [app.url]);
  const openEditor = useCallback(() => {
    void studioInvoke("studio_open", { name: app.name });
  }, [app.name]);
  const keepRunning = useCallback(() => {
    void studioInvoke("studio_login_item", { enabled: true });
  }, []);

  return (
    <View style={styles.split}>
      <View style={styles.chat}>
        <Text style={styles.title}>{app.name}</Text>
        <Text style={styles.note}>{app.progress}</Text>
        {app.versions.map((version) => (
          <VersionRow
            key={version.id}
            version={version}
            revertLabel={t("studio.revert")}
            onRevert={onRevert}
          />
        ))}
        <EditingTextInput
          key={changeKey}
          initialValue={change}
          onChangeText={onChange}
          placeholder={t("studio.changeThis")}
          style={styles.field}
          testID="studio-change"
        />
        <Button variant="default" onPress={onIterate} disabled={busy} testID="studio-iterate">
          {t("studio.iterate")}
        </Button>
        <Pressable onPress={onCompare} testID="studio-compare">
          <Text style={styles.link}>{t("studio.compare")}</Text>
        </Pressable>
        <Pressable onPress={copyUrl} testID="studio-copy-url">
          <Text style={styles.link}>{t("studio.copyUrl")}</Text>
        </Pressable>
        <Pressable onPress={openEditor} testID="studio-open-editor">
          <Text style={styles.link}>{t("studio.openEditor")}</Text>
        </Pressable>
        <Pressable onPress={keepRunning} testID="studio-login-item">
          <Text style={styles.link}>{t("studio.keepRunning")}</Text>
        </Pressable>
      </View>
      <View style={styles.preview}>
        <View style={styles.row}>
          <DeviceButton device="desktop" label={t("studio.desktop")} onChoose={onDevice} />
          <DeviceButton device="tablet" label={t("studio.tablet")} onChoose={onDevice} />
          <DeviceButton device="phone" label={t("studio.phone")} onChoose={onDevice} />
          <Pressable onPress={onSelect} testID="studio-select">
            <Text style={styles.link}>{t("studio.select")}</Text>
          </Pressable>
        </View>
        {compare && previous ? <Thumb uri={previous} wide /> : null}
        <PreviewFrame
          url={app.url}
          device={device}
          label={t("studio.preview")}
          selecting={selecting}
          onPicked={onPicked}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  title: {
    fontFamily: theme.fontFamily.display,
    fontSize: theme.fontSize["2xl"],
    color: theme.colors.foreground,
  },
  note: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  link: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    paddingVertical: theme.spacing[2],
  },
  row: { flexDirection: "row", gap: theme.spacing[2], alignItems: "center", flexWrap: "wrap" },
  field: {
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.lg,
    paddingVertical: theme.spacing[2],
  },
  split: { flexDirection: "row", gap: theme.spacing[4], minHeight: 480 },
  chat: { width: 360, gap: theme.spacing[2] },
  preview: { flex: 1, gap: theme.spacing[2] },
}));
