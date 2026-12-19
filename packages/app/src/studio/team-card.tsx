import { useCallback } from "react";
import { Pressable, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { Button } from "@/components/ui/button";
import { TeamAvatar } from "./team-avatar";
import { lineOf, who, type TeamCard } from "./team-member";

interface TeamMemberCardProps {
  member: TeamCard;
  thinksLike: string;
  editLabel?: string;
  onEdit?: () => void;
  onPress?: () => void;
  tone?: "settings" | "studio";
  testID: string;
}

function EditPersonaButton({
  label,
  onEdit,
  testID,
}: {
  label: string;
  onEdit: () => void;
  testID: string;
}) {
  return (
    <View style={styles.edit}>
      <Button variant="outline" size="sm" onPress={onEdit} testID={testID}>
        {label}
      </Button>
    </View>
  );
}

/** One teammate: monogram, role, who they think like, and the one-line principle. */
export function TeamMemberCard({
  member,
  thinksLike,
  editLabel,
  onEdit,
  onPress,
  tone = "settings",
  testID,
}: TeamMemberCardProps) {
  const edit = useCallback(() => onEdit?.(), [onEdit]);
  const body = (
    <View style={tone === "studio" ? styles.cardStudio : styles.card} testID={testID}>
      <TeamAvatar name={who(member)} active={member.active} tone={tone} />
      <View style={styles.copy}>
        <Text style={styles.role}>{member.role}</Text>
        <Text style={styles.like}>{thinksLike}</Text>
        <Text style={styles.principle}>{lineOf(member)}</Text>
        {editLabel && onEdit ? (
          <EditPersonaButton
            label={editLabel}
            onEdit={edit}
            testID={`factory-team-edit-${member.id}`}
          />
        ) : null}
      </View>
    </View>
  );
  if (!onPress) return body;
  return (
    <Pressable onPress={onPress} accessibilityRole="button">
      {body}
    </Pressable>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[3],
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
    minWidth: 0,
  },
  cardStudio: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[3],
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.factoryPanel,
    minWidth: 0,
  },
  copy: { flex: 1, gap: theme.spacing[1], minWidth: 0 },
  role: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  like: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  principle: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  edit: { alignSelf: "flex-start", marginTop: theme.spacing[1] },
}));
