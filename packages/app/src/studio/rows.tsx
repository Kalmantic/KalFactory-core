import { useCallback } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { Button } from "@/components/ui/button";
import type { LineDesignOption } from "@/clone/preview";
import { Thumb } from "./thumb";
import type { DeviceSize, StudioVersion } from "./types";

export function DesignPick({
  option,
  before,
  beforeLabel,
  afterLabel,
  pickLabel,
  selected,
  compact,
  onPick,
}: {
  option: LineDesignOption;
  before: string | null;
  beforeLabel: string;
  afterLabel: string;
  pickLabel: string;
  selected?: boolean;
  compact?: boolean;
  onPick: (id: string) => void;
}) {
  const press = useCallback(() => onPick(option.id), [onPick, option.id]);
  return (
    <View
      style={[styles.card, compact ? styles.cardCompact : null, selected ? styles.chosen : null]}
      testID={`studio-design-${option.id}`}
    >
      <View style={styles.pair}>
        <View style={styles.shot}>
          <Text style={styles.body}>{beforeLabel}</Text>
          {before ? (
            <Thumb uri={before} wide compact={compact} />
          ) : (
            <View style={compact ? styles.blankCompact : styles.blankWide} />
          )}
        </View>
        <View style={styles.shot}>
          <Text style={styles.body}>{afterLabel}</Text>
          {option.after ? (
            <Thumb uri={option.after} wide compact={compact} />
          ) : (
            <View style={compact ? styles.blankCompact : styles.blankWide} />
          )}
          {compact ? null : <Text style={styles.body}>{option.detail}</Text>}
        </View>
      </View>
      <Text style={compact ? styles.pickTitle : styles.title}>{option.title}</Text>
      <Text style={compact ? styles.pickBody : styles.body}>{option.rationale}</Text>
      <View style={styles.actions}>
        <Button variant="secondary" onPress={press} testID={`studio-pick-${option.id}`}>
          {pickLabel}
        </Button>
      </View>
    </View>
  );
}

export function VersionRow({
  version,
  label,
  currentLabel,
  revertLabel,
  onRevert,
}: {
  version: StudioVersion;
  label: string;
  currentLabel: string | null;
  revertLabel: string;
  onRevert: (sha: string) => void;
}) {
  const press = useCallback(() => onRevert(version.id), [onRevert, version.id]);
  return (
    <View style={styles.version}>
      {version.thumbnail ? <Thumb uri={version.thumbnail} /> : <View style={styles.blank} />}
      <View style={styles.copy}>
        <Text style={styles.body}>{label}</Text>
        {currentLabel ? <Text style={styles.body}>{currentLabel}</Text> : null}
      </View>
      <Button variant="ghost" size="sm" onPress={press} testID={`studio-revert-${version.id}`}>
        {revertLabel}
      </Button>
    </View>
  );
}

export function DeviceButton({
  device,
  label,
  selected,
  onChoose,
}: {
  device: DeviceSize;
  label: string;
  selected: boolean;
  onChoose: (device: DeviceSize) => void;
}) {
  const press = useCallback(() => onChoose(device), [device, onChoose]);
  return (
    <Button
      variant={selected ? "secondary" : "ghost"}
      size="sm"
      onPress={press}
      testID={`studio-device-${device}`}
    >
      {label}
    </Button>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: {
    gap: theme.spacing[2],
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface1,
  },
  cardCompact: { gap: theme.spacing[1], padding: theme.spacing[2] },
  chosen: { borderWidth: 2, borderColor: theme.colors.accent },
  title: { color: theme.colors.foreground, fontSize: 18 },
  pickTitle: { color: theme.colors.foreground, fontSize: 15 },
  pickBody: { color: theme.colors.foreground, fontSize: 13 },
  body: { color: theme.colors.foreground, fontSize: 16 },
  version: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  copy: { flex: 1, gap: theme.spacing[1] },
  blank: { width: 148, height: 92, backgroundColor: theme.colors.surface2 },
  blankWide: { width: "100%", height: 120, backgroundColor: theme.colors.surface2 },
  blankCompact: { width: "100%", height: 120, backgroundColor: theme.colors.surface2 },
  pair: { flexDirection: "row", gap: theme.spacing[2] },
  shot: { flex: 1, gap: theme.spacing[1] },
  actions: { alignItems: "flex-start" },
}));
