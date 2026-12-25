import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { EditingTextInput } from "@/components/ui/text-input";
import { studioInvoke } from "./client";

/** Research and interviews stay short. The person can open the notes. */
export function ResearchCard({ name }: { name: string }) {
  const { t } = useTranslation();
  const [research, setResearch] = useState("");
  const [interviews, setInterviews] = useState("");
  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState("");
  const toggle = useCallback(() => setOpen((value) => !value), []);

  useEffect(() => {
    void studioInvoke("studio_notes", { name })
      .then((value) => {
        if (!value || typeof value !== "object") return;
        if ("research" in value && typeof value.research === "string") setResearch(value.research);
        if ("interviews" in value && typeof value.interviews === "string") {
          setInterviews(value.interviews);
        }
        return null;
      })
      .catch(() => undefined);
  }, [name]);

  const saveNotes = useCallback(() => {
    if (!notes.trim()) return;
    void studioInvoke("studio_interview_notes", { name, notes: notes.trim() })
      .then((value) => {
        if (
          value &&
          typeof value === "object" &&
          "text" in value &&
          typeof value.text === "string"
        ) {
          setInterviews(value.text);
        }
        return null;
      })
      .catch(() => undefined);
  }, [name, notes]);

  if (!research && !interviews) return null;
  const summary =
    research.split("\n").find((line) => line.trim().length > 0) ?? t("studio.researchReady");

  return (
    <View style={styles.card} testID="studio-research">
      <Pressable onPress={toggle} testID="studio-research-open">
        <Text style={styles.body}>{summary}</Text>
      </Pressable>
      {open ? (
        <View style={styles.open}>
          <Text style={styles.body}>{research}</Text>
          <Text style={styles.body}>{interviews}</Text>
          <Text style={styles.body}>{t("studio.pasteNotes")}</Text>
          <EditingTextInput
            initialValue=""
            onChangeText={setNotes}
            onSubmitEditing={saveNotes}
            testID="studio-interview-notes"
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: {
    gap: theme.spacing[2],
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.factoryPanel,
  },
  open: { gap: theme.spacing[2] },
  body: { color: theme.colors.foreground, fontSize: 15 },
}));
