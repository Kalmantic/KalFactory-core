import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { BuiltinSkillEntry, SkillLibraryEntry } from "@openkals/protocol/messages";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useIsCompactFormFactor } from "@/constants/layout";
import { describeSkillSource, formatSkillBytes } from "./skill-format";

export type SkillDetailTarget =
  | { kind: "imported"; skill: SkillLibraryEntry }
  | { kind: "builtin"; skill: BuiltinSkillEntry };

export interface SkillDetailSheetProps {
  target: SkillDetailTarget;
  /** The live entry, so a toggle made here shows at once. */
  enabled: boolean;
  togglePending: boolean;
  updatePending: boolean;
  removePending: boolean;
  onToggle: (enabled: boolean) => void;
  onUpdate: () => void;
  onRemove: () => void;
  onClose: () => void;
}

export function SkillDetailSheet(props: SkillDetailSheetProps) {
  const { t } = useTranslation();
  const { target } = props;
  const header = useMemo<SheetHeader>(() => ({ title: target.skill.name }), [target.skill.name]);
  return (
    <AdaptiveModalSheet
      header={header}
      visible
      onClose={props.onClose}
      desktopMaxWidth={560}
      testID="skill-detail-sheet"
    >
      <View style={styles.body}>
        <Text style={styles.description} selectable>
          {target.skill.description}
        </Text>
        {target.kind === "imported" ? (
          <ImportedDetail {...props} skill={target.skill} />
        ) : (
          <Text style={styles.note}>
            {target.skill.installedForAgents
              ? t("settings.host.skillLibrary.builtinInstalled")
              : t("settings.host.skillLibrary.builtinNotInstalled")}
            {". "}
            {t("settings.host.skillLibrary.builtinHint")}
          </Text>
        )}
      </View>
    </AdaptiveModalSheet>
  );
}

function ImportedDetail({
  skill,
  enabled,
  togglePending,
  updatePending,
  removePending,
  onToggle,
  onUpdate,
  onRemove,
}: SkillDetailSheetProps & { skill: SkillLibraryEntry }) {
  const { t, i18n } = useTranslation();
  const size = useIsCompactFormFactor() ? "md" : "sm";
  const updated = useMemo(() => {
    const date = new Date(skill.updatedAt);
    return Number.isNaN(date.getTime()) ? skill.updatedAt : date.toLocaleDateString(i18n.language);
  }, [i18n.language, skill.updatedAt]);
  const toggle = useCallback((value: boolean) => onToggle(value), [onToggle]);
  return (
    <>
      <View style={styles.toggleRow}>
        <View style={styles.toggleText}>
          <Text style={styles.rowTitle}>{t("settings.host.skillLibrary.detail.useInFactory")}</Text>
          <Text style={styles.note}>{t("settings.host.skillLibrary.detail.useInFactoryHint")}</Text>
        </View>
        <Switch
          value={enabled}
          onValueChange={toggle}
          disabled={togglePending}
          accessibilityLabel={t("settings.host.skillLibrary.useInFactory", { name: skill.name })}
          testID="skill-detail-enabled"
        />
      </View>
      <View style={styles.facts}>
        <Fact
          label={t("settings.host.skillLibrary.detail.source")}
          value={`${t(`settings.host.skillLibrary.sources.${sourceKey(skill.source.kind)}`)} · ${describeSkillSource(skill.source)}`}
        />
        <Fact label={t("settings.host.skillLibrary.detail.folder")} value={skill.path} />
        <Fact
          label={t("settings.host.skillLibrary.detail.files")}
          value={`${skill.fileCount} · ${formatSkillBytes(skill.totalBytes)}`}
        />
        <Fact label={t("settings.host.skillLibrary.detail.updated")} value={updated} />
      </View>
      <View style={styles.actions}>
        <Button
          variant="outline"
          size={size}
          onPress={onRemove}
          disabled={removePending || updatePending}
          testID="skill-detail-remove"
        >
          {removePending
            ? t("settings.host.skillLibrary.detail.removing")
            : t("settings.host.skillLibrary.detail.remove")}
        </Button>
        <Button
          variant="secondary"
          size={size}
          onPress={onUpdate}
          disabled={updatePending || removePending}
          loading={updatePending}
          testID="skill-detail-update"
        >
          {updatePending
            ? t("settings.host.skillLibrary.detail.updating")
            : t("settings.host.skillLibrary.detail.update")}
        </Button>
      </View>
    </>
  );
}

export function sourceKey(kind: string): "git" | "url" | "local" | "other" {
  return kind === "git" || kind === "url" || kind === "local" ? kind : "other";
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.fact}>
      <Text style={styles.factLabel}>{label}</Text>
      <Text style={styles.factValue} selectable>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.spacing[4], paddingBottom: theme.spacing[2] },
  description: {
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.base,
  },
  toggleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[4],
  },
  toggleText: { flex: 1, minWidth: 0, gap: theme.spacing[1] },
  rowTitle: {
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.base,
  },
  note: {
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
  },
  facts: { gap: theme.spacing[2] },
  fact: { flexDirection: "row", gap: theme.spacing[3] },
  factLabel: {
    width: 64,
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
  },
  factValue: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
  },
  actions: { flexDirection: "row", justifyContent: "flex-end", gap: theme.spacing[2] },
}));
