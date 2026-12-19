import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { TeamStrip } from "./team-avatar";
import { TeamMemberCard } from "./team-card";
import { FALLBACK_TEAM, who, type TeamCard } from "./team-member";

/** Always show the nine pipeline seats. A clone run may only name some of them. */
function fullTeam(team: TeamCard[]): TeamCard[] {
  if (team.length === 0) return FALLBACK_TEAM;
  return FALLBACK_TEAM.map((fallback) => {
    const live = team.find((item) => item.id === fallback.id);
    if (!live) return fallback;
    const merged: TeamCard = {
      id: fallback.id,
      role: live.role || fallback.role,
      persona: who({
        id: fallback.id,
        role: live.role || fallback.role,
        persona: live.persona,
        name: live.name,
      }),
      principle: live.principle || fallback.principle,
      prompt: live.prompt,
      doing: live.doing,
      artifact: live.artifact,
      active: live.active,
    };
    return merged;
  });
}

function StudioMember({
  member,
  thinksLike,
  onOpen,
}: {
  member: TeamCard;
  thinksLike: string;
  onOpen: (id: string) => void;
}) {
  const open = useCallback(() => onOpen(member.id), [member.id, onOpen]);
  return (
    <TeamMemberCard
      member={member}
      thinksLike={thinksLike}
      onPress={open}
      tone="studio"
      testID={`studio-member-${member.id}`}
    />
  );
}

/** Nine members. Each card says who they think like, and opens the artifact. */
export function TeamNotes({
  team,
  note,
  onOpen,
}: {
  team: TeamCard[];
  note: string;
  onOpen?: (id: string) => void;
}) {
  const { t } = useTranslation();
  const roles = fullTeam(team);
  const [openId, setOpenId] = useState<string | null>(null);
  const open = useCallback(
    (id: string) => {
      setOpenId((current) => (current === id ? null : id));
      onOpen?.(id);
    },
    [onOpen],
  );
  const opened = roles.find((role) => role.id === openId);
  const strip = roles.map((role) => ({
    id: role.id,
    name: who(role),
    active: role.active,
  }));
  return (
    <View style={styles.list} testID="studio-team">
      <TeamStrip members={strip} testID="studio-team-strip" tone="studio" />
      {roles.map((role) => (
        <StudioMember
          key={role.id}
          member={role}
          thinksLike={t("studio.thinksLikeName", { name: who(role) })}
          onOpen={open}
        />
      ))}
      {opened?.artifact ? <Text style={styles.note}>{opened.artifact}</Text> : null}
      {note ? <Text style={styles.note}>{note}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  list: { gap: theme.spacing[2] },
  note: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
