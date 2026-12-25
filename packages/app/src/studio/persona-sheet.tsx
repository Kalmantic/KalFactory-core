import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { studioInvoke } from "./client";
import { readSavedPersona, type Persona } from "./team-member";

interface Draft {
  persona: string;
  prompt: string;
  resetKey: number;
  pending: "save" | "reset" | null;
  error: string | null;
}

function PersonaFooter({
  busy,
  canSave,
  pending,
  resetLabel,
  saveLabel,
  onReset,
  onSave,
}: {
  busy: boolean;
  canSave: boolean;
  pending: Draft["pending"];
  resetLabel: string;
  saveLabel: string;
  onReset: () => void;
  onSave: () => void;
}) {
  return (
    <View style={styles.footer}>
      <Button
        variant="outline"
        onPress={onReset}
        disabled={busy}
        loading={pending === "reset"}
        testID="factory-persona-reset"
      >
        {resetLabel}
      </Button>
      <Button
        variant="default"
        onPress={onSave}
        disabled={!canSave || busy}
        loading={pending === "save"}
        testID="factory-persona-save"
      >
        {saveLabel}
      </Button>
    </View>
  );
}

function openDraft(member: Persona): Draft {
  return {
    persona: member.persona,
    prompt: member.prompt,
    resetKey: 0,
    pending: null,
    error: null,
  };
}

/** Edit one persona. Reset writes the default file in ~/KalFactory/team. */
export function PersonaSheet({
  member,
  onClose,
  onSaved,
}: {
  member: Persona;
  onClose: () => void;
  onSaved: (next: Persona) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(() => openDraft(member));
  const canSave = draft.persona.trim().length > 0 && draft.prompt.trim().length > 0;
  const busy = draft.pending !== null;

  const setPersona = useCallback((persona: string) => {
    setDraft((current) => ({ ...current, persona, error: null }));
  }, []);
  const setPrompt = useCallback((prompt: string) => {
    setDraft((current) => ({ ...current, prompt, error: null }));
  }, []);

  const save = useCallback(() => {
    if (!canSave || busy) return;
    setDraft((current) => ({ ...current, pending: "save", error: null }));
    void studioInvoke("studio_team_save", {
      ...member,
      persona: draft.persona.trim(),
      prompt: draft.prompt.trim(),
    })
      .then((value) => {
        const saved = readSavedPersona(value);
        if (!saved) throw new Error(t("studio.personaSaveFailed"));
        onSaved(saved);
        onClose();
        return saved;
      })
      .catch(() => {
        setDraft((current) => ({
          ...current,
          pending: null,
          error: t("studio.personaSaveFailed"),
        }));
      });
  }, [busy, canSave, draft.persona, draft.prompt, member, onClose, onSaved, t]);

  const reset = useCallback(() => {
    if (busy) return;
    setDraft((current) => ({ ...current, pending: "reset", error: null }));
    void studioInvoke("studio_team_reset", { id: member.id })
      .then((value) => {
        const saved = readSavedPersona(value);
        if (!saved) throw new Error(t("studio.personaResetFailed"));
        onSaved(saved);
        setDraft((current) => ({
          persona: saved.persona,
          prompt: saved.prompt,
          resetKey: current.resetKey + 1,
          pending: null,
          error: null,
        }));
        return saved;
      })
      .catch(() => {
        setDraft((current) => ({
          ...current,
          pending: null,
          error: t("studio.personaResetFailed"),
        }));
      });
  }, [busy, member.id, onSaved, t]);

  const header = useMemo(
    () => ({ title: t("studio.editPersona"), subtitle: member.role }),
    [member.role, t],
  );
  const footer = useMemo(
    () => (
      <PersonaFooter
        busy={busy}
        canSave={canSave}
        pending={draft.pending}
        resetLabel={t("studio.resetDefault")}
        saveLabel={t("studio.savePersona")}
        onReset={reset}
        onSave={save}
      />
    ),
    [busy, canSave, draft.pending, reset, save, t],
  );

  return (
    <AdaptiveModalSheet
      header={header}
      visible
      onClose={onClose}
      desktopMaxWidth={520}
      testID="factory-persona-sheet"
      footer={footer}
    >
      <Field label={t("studio.personaName")}>
        <FormTextInput
          appearance="soft"
          initialValue={draft.persona}
          resetKey={draft.resetKey}
          onChangeText={setPersona}
          editable={!busy}
          testID="factory-persona-name"
        />
      </Field>
      <Field label={t("studio.personaPrompt")}>
        <FormTextInput
          appearance="soft"
          initialValue={draft.prompt}
          resetKey={draft.resetKey}
          onChangeText={setPrompt}
          editable={!busy}
          multiline
          minimumRows={8}
          testID="factory-persona-prompt"
        />
      </Field>
      {draft.error ? <Text style={styles.error}>{draft.error}</Text> : null}
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  footer: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
  },
  error: {
    color: theme.colors.sendbackText,
    fontSize: theme.fontSize.sm,
  },
}));
