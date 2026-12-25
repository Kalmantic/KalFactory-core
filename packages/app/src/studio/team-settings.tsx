import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { SettingsSection } from "@/screens/settings/settings-section";
import { studioInvoke } from "./client";
import { PersonaSheet } from "./persona-sheet";
import { TeamStrip } from "./team-avatar";
import { TeamMemberCard } from "./team-card";
import { readTeam, who, type Persona } from "./team-member";

function MemberCard({
  member,
  thinksLike,
  editLabel,
  onEdit,
}: {
  member: Persona;
  thinksLike: string;
  editLabel: string;
  onEdit: (id: string) => void;
}) {
  const edit = useCallback(() => onEdit(member.id), [member.id, onEdit]);
  return (
    <View style={styles.cell}>
      <TeamMemberCard
        member={member}
        thinksLike={thinksLike}
        editLabel={editLabel}
        onEdit={edit}
        testID={`factory-team-${member.id}`}
      />
    </View>
  );
}

/** Settings > Your team. Each prompt lives in ~/KalFactory/team. */
export function TeamSettings() {
  const { t } = useTranslation();
  const [team, setTeam] = useState<Persona[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);

  useEffect(() => {
    void studioInvoke("studio_team")
      .then((value) => setTeam(readTeam(value)))
      .catch(() => undefined);
  }, []);

  const saved = useCallback((next: Persona) => {
    setTeam((current) => current.map((item) => (item.id === next.id ? next : item)));
  }, []);
  const close = useCallback(() => setEditingId(null), []);
  const editing = team.find((item) => item.id === editingId) ?? null;
  const strip = team.map((member) => ({ id: member.id, name: who(member) }));

  return (
    <SettingsSection title={t("studio.yourTeam")} testID="factory-your-team">
      <Text style={styles.help}>{t("studio.teamHelp")}</Text>
      <TeamStrip members={strip} testID="factory-team-strip" />
      <View style={styles.grid}>
        {team.map((member) => (
          <MemberCard
            key={member.id}
            member={member}
            thinksLike={t("studio.thinksLikeName", { name: member.persona })}
            editLabel={t("studio.editPersona")}
            onEdit={setEditingId}
          />
        ))}
      </View>
      {editing ? (
        <PersonaSheet key={editing.id} member={editing} onClose={close} onSaved={saved} />
      ) : null}
    </SettingsSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  help: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[3],
  },
  cell: {
    flexGrow: 1,
    flexBasis: 280,
    minWidth: 0,
  },
}));
