import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { EditingTextInput } from "@/components/ui/text-input";
import { studioInvoke } from "./client";

interface Persona {
  id: string;
  role: string;
  persona: string;
  principle: string;
  model: string;
  prompt: string;
}

function readTeam(value: unknown): Persona[] {
  if (!value || typeof value !== "object" || !("team" in value) || !Array.isArray(value.team)) {
    return [];
  }
  return value.team.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    if (!("id" in item) || typeof item.id !== "string") return [];
    if (!("role" in item) || typeof item.role !== "string") return [];
    if (!("persona" in item) || typeof item.persona !== "string") return [];
    if (!("principle" in item) || typeof item.principle !== "string") return [];
    if (!("model" in item) || typeof item.model !== "string") return [];
    if (!("prompt" in item) || typeof item.prompt !== "string") return [];
    return [
      {
        id: item.id,
        role: item.role,
        persona: item.persona,
        principle: item.principle,
        model: item.model,
        prompt: item.prompt,
      },
    ];
  });
}

function MemberEditor({ member, onSaved }: { member: Persona; onSaved: (next: Persona) => void }) {
  const { t } = useTranslation();
  const [prompt, setPrompt] = useState(member.prompt);
  const save = useCallback(() => {
    const next = { ...member, prompt };
    void (async () => {
      await studioInvoke("studio_team_save", next);
      onSaved(next);
    })();
  }, [member, onSaved, prompt]);
  return (
    <View style={styles.member} testID={`factory-team-${member.id}`}>
      <Text style={styles.body}>
        {member.role} · {t("studio.thinksLike")} {member.persona}
      </Text>
      <Text style={styles.meta}>{member.principle}</Text>
      <Text style={styles.meta}>{member.model}</Text>
      <EditingTextInput
        initialValue={member.prompt}
        onChangeText={setPrompt}
        onSubmitEditing={save}
        multiline
        testID={`factory-team-prompt-${member.id}`}
      />
    </View>
  );
}

/** Settings > Your team. Each prompt lives in ~/KalFactory/team. */
export function TeamSettings() {
  const { t } = useTranslation();
  const [team, setTeam] = useState<Persona[]>([]);
  const [open, setOpen] = useState(false);
  const toggle = useCallback(() => setOpen((value) => !value), []);

  useEffect(() => {
    void studioInvoke("studio_team")
      .then((value) => setTeam(readTeam(value)))
      .catch(() => undefined);
  }, []);

  const saved = useCallback((next: Persona) => {
    setTeam((current) => current.map((item) => (item.id === next.id ? next : item)));
  }, []);

  return (
    <View style={styles.page} testID="factory-your-team">
      <Pressable onPress={toggle} testID="factory-your-team-open">
        <Text style={styles.label}>{t("studio.yourTeam")}</Text>
      </Pressable>
      {open
        ? team.map((member) => <MemberEditor key={member.id} member={member} onSaved={saved} />)
        : team.map((member) => (
            <Text key={member.id} style={styles.body}>
              {member.role} · {t("studio.thinksLike")} {member.persona}
            </Text>
          ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: { gap: theme.spacing[2] },
  member: { gap: theme.spacing[1] },
  label: { color: theme.colors.foreground, fontSize: 16 },
  body: { color: theme.colors.foreground, fontSize: 16 },
  meta: { color: theme.colors.foreground, fontSize: 15 },
}));
