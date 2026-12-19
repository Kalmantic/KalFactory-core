import { useCallback } from "react";
import { Pressable, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import type { LineDesignOption } from "@/clone/preview";
import { Thumb } from "./thumb";
import type { DeviceSize, StudioVersion } from "./types";

export function DesignPick({
  option,
  onPick,
}: {
  option: LineDesignOption;
  onPick: (id: string) => void;
}) {
  const press = useCallback(() => onPick(option.id), [onPick, option.id]);
  return (
    <Pressable onPress={press} testID={`studio-design-${option.id}`}>
      <Text style={styles.title}>{option.title}</Text>
      <Text style={styles.note}>{option.rationale}</Text>
    </Pressable>
  );
}

export function VersionRow({
  version,
  revertLabel,
  onRevert,
}: {
  version: StudioVersion;
  revertLabel: string;
  onRevert: (sha: string) => void;
}) {
  const press = useCallback(() => onRevert(version.id), [onRevert, version.id]);
  return (
    <View style={styles.version}>
      {version.thumbnail ? <Thumb uri={version.thumbnail} /> : null}
      <Text style={styles.note}>{version.message}</Text>
      <Pressable onPress={press} testID={`studio-revert-${version.id}`}>
        <Text style={styles.link}>{revertLabel}</Text>
      </Pressable>
    </View>
  );
}

export function DeviceButton({
  device,
  label,
  onChoose,
}: {
  device: DeviceSize;
  label: string;
  onChoose: (device: DeviceSize) => void;
}) {
  const press = useCallback(() => onChoose(device), [device, onChoose]);
  return (
    <Pressable onPress={press} testID={`studio-device-${device}`}>
      <Text style={styles.link}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create((theme) => ({
  title: {
    fontFamily: theme.fontFamily.display,
    fontSize: theme.fontSize.lg,
    color: theme.colors.foreground,
  },
  note: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  link: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    paddingVertical: theme.spacing[2],
  },
  version: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
}));
