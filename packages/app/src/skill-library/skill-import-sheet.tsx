import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { SkillImportPreview, SkillLibrarySnapshot } from "@openkals/protocol/messages";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useIsCompactFormFactor } from "@/constants/layout";
import { describeSkillSource, formatSkillBytes } from "./skill-format";
import {
  openSkillImportForm,
  type SkillImportForm,
  type SkillImportKind,
  type SkillImportState,
  type SkillImportTransport,
} from "./skill-import-model";

export interface SkillImportSheetProps {
  transport: SkillImportTransport;
  kind: SkillImportKind;
  /** Set for Update from source: the sheet opens on this preview. */
  preview?: SkillImportPreview | null;
  onClose: () => void;
  onInstalled: (snapshot: SkillLibrarySnapshot, preview: SkillImportPreview) => void;
}

/** Mount only while open; a fresh form per open (docs/forms.md). */
export function SkillImportSheet(props: SkillImportSheetProps) {
  const { t } = useTranslation();
  const { onClose, onInstalled } = props;
  const [form] = useState(() =>
    openSkillImportForm({
      transport: props.transport,
      kind: props.kind,
      preview: props.preview ?? null,
      onInstalled,
    }),
  );
  useEffect(() => () => form.close(), [form]);
  const state = useSyncExternalStore(form.subscribe, form.getState, form.getState);
  const close = useCallback(() => {
    form.close();
    onClose();
  }, [form, onClose]);
  const back = useCallback(() => form.back(), [form]);
  const onPreviewStep = state.step === "preview" || state.step === "installing";
  const isUpdate = Boolean(props.preview);
  const header = useMemo<SheetHeader>(
    () => ({
      title: onPreviewStep
        ? t(
            isUpdate
              ? "settings.host.skillLibrary.import.updateTitle"
              : "settings.host.skillLibrary.import.previewTitle",
          )
        : t("settings.host.skillLibrary.import.title"),
      ...(onPreviewStep && !isUpdate
        ? { back: { onPress: back, label: t("settings.host.skillLibrary.import.back") } }
        : {}),
    }),
    [back, isUpdate, onPreviewStep, t],
  );
  return (
    <AdaptiveModalSheet
      header={header}
      visible
      onClose={close}
      desktopMaxWidth={560}
      testID="skill-import-sheet"
    >
      {onPreviewStep && state.preview ? (
        <PreviewStep form={form} state={state} preview={state.preview} onCancel={close} />
      ) : (
        <SourceStep form={form} state={state} onCancel={close} />
      )}
    </AdaptiveModalSheet>
  );
}

function SourceStep({
  form,
  state,
  onCancel,
}: {
  form: SkillImportForm;
  state: SkillImportState;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const size = useIsCompactFormFactor() ? "md" : "sm";
  const busy = state.step === "fetching";
  const kinds = useMemo(
    () =>
      (["git", "url", "local"] as const).map((value) => ({
        value,
        label: t(`settings.host.skillLibrary.sources.${value}`),
        testID: `skill-import-kind-${value}`,
      })),
    [t],
  );
  const setKind = useCallback((kind: SkillImportKind) => form.setKind(kind), [form]);
  const setUrl = useCallback((value: string) => form.setField("url", value), [form]);
  const setRef = useCallback((value: string) => form.setField("ref", value), [form]);
  const setSubpath = useCallback((value: string) => form.setField("subpath", value), [form]);
  const setPath = useCallback((value: string) => form.setField("path", value), [form]);
  const preview = useCallback(() => void form.requestPreview(), [form]);
  const error = state.missingSource ? t("settings.host.skillLibrary.import.required") : state.error;
  return (
    <View style={styles.body}>
      <SegmentedControl
        options={kinds}
        value={state.kind}
        onValueChange={setKind}
        size={size}
        testID="skill-import-kind"
      />
      {state.kind === "git" ? (
        <>
          <Field label={t("settings.host.skillLibrary.import.repoUrl")}>
            <FormTextInput
              key="git-url"
              initialValue={state.fields.url}
              onChangeText={setUrl}
              placeholder={t("settings.host.skillLibrary.import.repoUrlPlaceholder")}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              editable={!busy}
              size={size}
              testID="skill-import-git-url"
            />
          </Field>
          <View style={styles.pair}>
            <View style={styles.pairItem}>
              <Field label={t("settings.host.skillLibrary.import.ref")}>
                <FormTextInput
                  initialValue={state.fields.ref}
                  onChangeText={setRef}
                  placeholder={t("settings.host.skillLibrary.import.refPlaceholder")}
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!busy}
                  size={size}
                  testID="skill-import-git-ref"
                />
              </Field>
            </View>
            <View style={styles.pairItem}>
              <Field label={t("settings.host.skillLibrary.import.subpath")}>
                <FormTextInput
                  initialValue={state.fields.subpath}
                  onChangeText={setSubpath}
                  placeholder={t("settings.host.skillLibrary.import.subpathPlaceholder")}
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!busy}
                  size={size}
                  testID="skill-import-git-subpath"
                />
              </Field>
            </View>
          </View>
        </>
      ) : null}
      {state.kind === "url" ? (
        <Field label={t("settings.host.skillLibrary.import.url")}>
          <FormTextInput
            key="url"
            initialValue={state.fields.url}
            onChangeText={setUrl}
            placeholder={t("settings.host.skillLibrary.import.urlPlaceholder")}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            editable={!busy}
            size={size}
            testID="skill-import-url"
          />
        </Field>
      ) : null}
      {state.kind === "local" ? (
        <Field label={t("settings.host.skillLibrary.import.folder")}>
          <FormTextInput
            initialValue={state.fields.path}
            onChangeText={setPath}
            placeholder={t("settings.host.skillLibrary.import.folderPlaceholder")}
            autoCapitalize="none"
            autoCorrect={false}
            editable={!busy}
            size={size}
            testID="skill-import-folder"
          />
        </Field>
      ) : null}
      {error ? (
        <Text style={styles.error} testID="skill-import-error">
          {error}
        </Text>
      ) : null}
      <View style={styles.actions}>
        <Button variant="secondary" size={size} onPress={onCancel} disabled={busy}>
          {t("settings.host.skillLibrary.import.cancel")}
        </Button>
        <Button
          variant="default"
          size={size}
          onPress={preview}
          disabled={busy || !state.canPreview}
          loading={busy}
          testID="skill-import-preview"
        >
          {busy
            ? t("settings.host.skillLibrary.import.fetching")
            : t("settings.host.skillLibrary.import.preview")}
        </Button>
      </View>
    </View>
  );
}

function PreviewStep({
  form,
  state,
  preview,
  onCancel,
}: {
  form: SkillImportForm;
  state: SkillImportState;
  preview: SkillImportPreview;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const size = useIsCompactFormFactor() ? "md" : "sm";
  const installing = state.step === "installing";
  const install = useCallback(() => void form.install(), [form]);
  return (
    <View style={styles.body} testID="skill-import-preview-step">
      <View style={styles.identity}>
        <Text style={styles.name}>{preview.name}</Text>
        <Text style={styles.description}>{preview.description}</Text>
      </View>
      <View style={styles.facts}>
        <Fact
          label={t("settings.host.skillLibrary.import.from")}
          value={describeSkillSource(preview.source)}
        />
        <Fact
          label={t("settings.host.skillLibrary.import.files")}
          value={`${preview.fileCount} · ${formatSkillBytes(preview.totalBytes)}`}
        />
      </View>
      <ScrollView style={styles.fileList} nestedScrollEnabled testID="skill-import-files">
        {preview.files.map((file) => (
          <View key={file.path} style={styles.fileRow}>
            <Text style={styles.filePath} numberOfLines={1}>
              {file.path}
            </Text>
            <Text style={styles.fileSize}>{formatSkillBytes(file.bytes)}</Text>
          </View>
        ))}
      </ScrollView>
      {preview.replaces ? (
        <Text style={styles.note}>
          {t("settings.host.skillLibrary.import.replaces", { name: preview.name })}
        </Text>
      ) : null}
      <Text style={styles.note}>{t("settings.host.skillLibrary.import.trust")}</Text>
      {state.error ? <Text style={styles.error}>{state.error}</Text> : null}
      <View style={styles.actions}>
        <Button variant="secondary" size={size} onPress={onCancel} disabled={installing}>
          {t("settings.host.skillLibrary.import.cancel")}
        </Button>
        <Button
          variant="default"
          size={size}
          onPress={install}
          disabled={installing}
          loading={installing}
          testID="skill-import-install"
        >
          {t(installLabelKey(installing, preview.replaces))}
        </Button>
      </View>
    </View>
  );
}

function installLabelKey(installing: boolean, replaces: boolean): string {
  if (installing) return "settings.host.skillLibrary.import.installing";
  return replaces
    ? "settings.host.skillLibrary.import.replace"
    : "settings.host.skillLibrary.import.install";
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
  pair: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[3] },
  pairItem: { flexGrow: 1, flexBasis: 180, minWidth: 0 },
  identity: { gap: theme.spacing[1] },
  name: {
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  description: {
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.base,
  },
  facts: { gap: theme.spacing[2] },
  fact: { flexDirection: "row", gap: theme.spacing[3] },
  factLabel: {
    width: 56,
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
  fileList: {
    maxHeight: 180,
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
    paddingVertical: theme.spacing[2],
  },
  fileRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: theme.spacing[3],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[1],
  },
  filePath: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.sm,
  },
  fileSize: {
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.sm,
  },
  note: {
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
  },
  error: {
    color: theme.colors.sendbackText,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
  },
  actions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
  },
}));
