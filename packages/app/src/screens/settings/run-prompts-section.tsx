import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SOFT_CONTROL_RADIUS } from "@/components/ui/control-geometry";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isWeb } from "@/constants/platform";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { SettingsSection } from "@/screens/settings/settings-section";
import { settingsStyles } from "@/styles/settings";
import {
  openRunPromptsModel,
  RUN_PROMPT_KINDS,
  runPromptDirty,
  selectedRunPrompt,
  type RunPromptKind,
  type RunPromptsModel,
  type RunPromptsState,
} from "./run-prompts-model";

/** Brief, verification and handoff guidance for Factory runs, next to Role prompts. */
export function RunPromptsSection({ serverId }: { serverId: string }) {
  const connected = useHostRuntimeIsConnected(serverId);
  const client = useHostRuntimeClient(serverId);
  if (!connected || !client) return null;
  return <ConnectedRunPrompts key={serverId} serverId={serverId} />;
}

function ConnectedRunPrompts({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const [model] = useState(() =>
    openRunPromptsModel({
      invoke: (method, input) => {
        if (!client) return Promise.reject(new Error(t("settings.host.runPrompts.unavailable")));
        return client.invokePluginRpc("software-factory", method, input);
      },
    }),
  );
  useEffect(() => {
    void model.load();
    return () => model.close();
  }, [model]);
  const state = useSyncExternalStore(model.subscribe, model.getState, model.getState);
  const size = useIsCompactFormFactor() ? "md" : "sm";
  const retry = useCallback(() => void model.load(), [model]);
  const select = useCallback((kind: RunPromptKind) => model.select(kind), [model]);
  const options = useMemo(
    () =>
      RUN_PROMPT_KINDS.map((kind) => ({
        value: kind,
        label: t(`settings.host.runPrompts.kinds.${kind}`),
        testID: `run-prompts-kind-${kind}`,
      })),
    [t],
  );
  return (
    <SettingsSection title={t("settings.host.runPrompts.title")} testID="run-prompts-section">
      <Text style={settingsStyles.rowHint}>{t("settings.host.runPrompts.hint")}</Text>
      {state.status !== "loaded" ? (
        <View style={settingsStyles.card}>
          <Text style={styles.note}>
            {state.status === "loading"
              ? t("settings.host.runPrompts.loading")
              : (state.detail ?? t("settings.host.runPrompts.unavailable"))}
          </Text>
          {state.status === "unavailable" ? (
            <Button variant="ghost" size={size} onPress={retry}>
              {t("settings.host.runPrompts.reload")}
            </Button>
          ) : null}
        </View>
      ) : (
        <View style={styles.stack}>
          <SegmentedControl
            options={options}
            value={state.selected}
            onValueChange={select}
            size={size}
            style={styles.kinds}
            testID="run-prompts-kinds"
          />
          <RunPromptEditor key={state.editorVersion} model={model} state={state} />
        </View>
      )}
    </SettingsSection>
  );
}

function RunPromptEditor({ model, state }: { model: RunPromptsModel; state: RunPromptsState }) {
  const { t } = useTranslation();
  const size = useIsCompactFormFactor() ? "md" : "sm";
  const entry = selectedRunPrompt(state);
  const edit = useCallback((value: string) => model.edit(value), [model]);
  const save = useCallback(() => void model.save(), [model]);
  const reset = useCallback(() => void model.reset(), [model]);
  const cancel = useCallback(() => model.cancel(), [model]);
  const reload = useCallback(() => void model.load(), [model]);
  const toggleDefault = useCallback(() => model.toggleDefault(), [model]);
  if (!entry) return null;
  const dirty = runPromptDirty(state);
  const length = state.draft.trim().length;
  const over = length > entry.maxLength;
  return (
    <View style={styles.form} testID="run-prompts-editor">
      <View style={styles.headerRow}>
        <Text style={styles.kindHint}>{t(`settings.host.runPrompts.kindHints.${entry.kind}`)}</Text>
        <Text style={styles.status} testID="run-prompts-status">
          {entry.custom
            ? t("settings.host.runPrompts.custom")
            : t("settings.host.runPrompts.default")}
        </Text>
      </View>
      <FormTextInput
        initialValue={state.draft}
        onChangeText={edit}
        multiline
        minimumRows={8}
        editable={!state.pending}
        size={size}
        appearance="soft"
        accessibilityLabel={t(`settings.host.runPrompts.kinds.${entry.kind}`)}
        testID="run-prompts-text"
      />
      <View style={styles.metaRow}>
        <Button
          variant="ghost"
          size="xs"
          style={styles.softButton}
          onPress={toggleDefault}
          testID="run-prompts-show-default"
        >
          {state.showDefault
            ? t("settings.host.runPrompts.hideDefault")
            : t("settings.host.runPrompts.showDefault")}
        </Button>
        <Text style={over ? styles.countOver : styles.count} testID="run-prompts-count">
          {t("settings.host.runPrompts.count", { count: length, max: entry.maxLength })}
        </Text>
      </View>
      {state.showDefault ? (
        <View style={styles.defaultBlock} testID="run-prompts-default">
          <Text style={styles.defaultText} selectable>
            {entry.defaultText}
          </Text>
        </View>
      ) : null}
      <Text style={styles.note}>{t("settings.host.runPrompts.contract")}</Text>
      {state.error ? (
        <Alert
          variant="error"
          title={t(`settings.host.runPrompts.errors.${state.error}`, { max: entry.maxLength })}
          description={state.detail ?? undefined}
          testID="run-prompts-error"
        >
          {state.error === "stale" ? (
            <Button size={size} variant="outline" style={styles.softButton} onPress={reload}>
              {t("settings.host.runPrompts.reload")}
            </Button>
          ) : null}
        </Alert>
      ) : null}
      <View style={styles.actions}>
        {state.saved ? (
          <Text style={styles.saved} testID="run-prompts-saved">
            {t("settings.host.runPrompts.saved")}
          </Text>
        ) : null}
        {entry.custom ? (
          <Button
            size={size}
            variant="ghost"
            style={styles.softButton}
            disabled={state.pending}
            onPress={reset}
            testID="run-prompts-reset"
          >
            {t("settings.host.runPrompts.reset")}
          </Button>
        ) : null}
        <Button
          size={size}
          variant="ghost"
          style={styles.softButton}
          disabled={state.pending || !dirty}
          onPress={cancel}
          testID="run-prompts-cancel"
        >
          {t("settings.host.runPrompts.cancel")}
        </Button>
        <Button
          size={size}
          variant="secondary"
          style={styles.softButton}
          disabled={state.pending || !dirty || over}
          onPress={save}
          testID="run-prompts-save"
        >
          {state.pending
            ? t("settings.host.runPrompts.saving")
            : t("settings.host.runPrompts.save")}
        </Button>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  stack: { gap: theme.spacing[3] },
  kinds: { alignSelf: "flex-start" },
  form: {
    gap: theme.spacing[3],
    padding: theme.spacing[6],
    borderRadius: SOFT_CONTROL_RADIUS,
    backgroundColor: theme.colors.surface0,
    // RN Web cannot apply shadowOpacity to Unistyles CSS-variable colors.
    ...(isWeb
      ? { boxShadow: `0 2px 12px color-mix(in srgb, ${theme.colors.foreground} 4%, transparent)` }
      : {
          shadowColor: theme.colors.foreground,
          shadowOpacity: 0.04,
          shadowOffset: { width: 0, height: 2 },
          shadowRadius: 12,
          elevation: 1,
        }),
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: theme.spacing[3],
  },
  kindHint: {
    flex: 1,
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.base,
  },
  status: {
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
  },
  metaRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  count: {
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.sm,
  },
  countOver: {
    color: theme.colors.sendbackText,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.sm,
  },
  defaultBlock: {
    padding: theme.spacing[3],
    borderRadius: SOFT_CONTROL_RADIUS,
    backgroundColor: theme.colors.surface2,
  },
  defaultText: {
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
  },
  note: {
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
  },
  saved: {
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
    marginRight: "auto",
  },
  softButton: {
    borderRadius: SOFT_CONTROL_RADIUS,
    outlineColor: theme.colors.foregroundExtraMuted,
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
  },
}));
