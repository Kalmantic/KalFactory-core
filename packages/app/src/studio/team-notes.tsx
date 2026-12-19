import { useCallback, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

export interface TeamCard {
  id: string;
  role: string;
  persona?: string;
  name?: string;
  principle?: string;
  prompt?: string;
  doing?: string;
  artifact?: string;
  active?: boolean;
}

function who(member: TeamCard): string {
  return member.persona || member.name || member.role;
}

function lineOf(member: TeamCard): string {
  return member.doing || member.principle || member.prompt?.split("\n")[0] || "";
}

const FALLBACK: TeamCard[] = [
  {
    id: "researcher",
    role: "Researcher",
    persona: "April Dunford",
    principle: "Name the alternatives, the unique value, and the market category.",
  },
  {
    id: "interviewer",
    role: "Interviewer",
    persona: "Rob Fitzpatrick",
    principle: "Ask about past behavior. Do not pitch, and do not ask for compliments.",
  },
  {
    id: "pm",
    role: "PM",
    persona: "Jason Cohen",
    principle: "Name the customer pain and cut what they would not pay for.",
  },
  {
    id: "designer",
    role: "Designer",
    persona: "Julie Zhuo",
    principle: "Ask what the user is trying to do, then leave one next action.",
  },
  {
    id: "architect",
    role: "Architect",
    persona: "Martin Fowler",
    principle: "Keep the data model simple and the boundaries clear enough to change.",
  },
  {
    id: "frontend",
    role: "Frontend",
    persona: "Boris Cherny",
    principle: "Plan the UI, change it in small steps, and check the page.",
  },
  {
    id: "backend",
    role: "Backend",
    persona: "Boris Cherny",
    principle: "Plan the data and APIs, then check the running result.",
  },
  {
    id: "tester",
    role: "Tester",
    persona: "Kent Beck",
    principle: "Write a small test for the behavior, then make it pass.",
  },
  {
    id: "verifier",
    role: "Verifier",
    persona: "Margaret Hamilton",
    principle: "Assume a failure mode and require evidence before done.",
  },
];

function initials(name: string): string {
  return name
    .split(" ")
    .map((part) => part[0] ?? "")
    .join("")
    .slice(0, 2);
}

function MemberCard({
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
    <Pressable onPress={open} style={styles.row} testID={`studio-member-${member.id}`}>
      <View style={member.active ? styles.avatarOn : styles.avatar}>
        <Text style={styles.initial}>{initials(who(member))}</Text>
      </View>
      <View style={styles.copy}>
        <Text style={styles.role}>
          {member.role} · {thinksLike} {who(member)}
        </Text>
        <Text style={styles.note}>{lineOf(member)}</Text>
      </View>
    </Pressable>
  );
}

/** Nine members. Each card says who they think like, and opens the artifact. */
export function TeamNotes({
  team,
  note,
  thinksLike,
  onOpen,
}: {
  team: TeamCard[];
  note: string;
  thinksLike: string;
  onOpen?: (id: string) => void;
}) {
  const roles = team.length > 0 ? team : FALLBACK;
  const [openId, setOpenId] = useState<string | null>(null);
  const open = useCallback(
    (id: string) => {
      setOpenId((current) => (current === id ? null : id));
      onOpen?.(id);
    },
    [onOpen],
  );
  const opened = roles.find((role) => role.id === openId);
  return (
    <View style={styles.list} testID="studio-team">
      <View style={styles.strip} testID="studio-team-strip">
        {roles.map((role) => (
          <View key={role.id} style={role.active ? styles.avatarOn : styles.avatar}>
            <Text style={styles.initial}>{initials(who(role))}</Text>
          </View>
        ))}
      </View>
      {roles.map((role) => (
        <MemberCard key={role.id} member={role} thinksLike={thinksLike} onOpen={open} />
      ))}
      {opened?.artifact ? <Text style={styles.note}>{opened.artifact}</Text> : null}
      {note ? <Text style={styles.note}>{note}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  list: { gap: theme.spacing[3] },
  strip: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[1] },
  row: { flexDirection: "row", gap: theme.spacing[2], alignItems: "flex-start" },
  avatar: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.factoryPanel,
  },
  avatarOn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.factoryAccent,
  },
  initial: { color: theme.colors.foreground, fontSize: 11 },
  copy: { flex: 1, gap: 2 },
  role: { color: theme.colors.foreground, fontSize: 15, fontWeight: theme.fontWeight.medium },
  note: { color: theme.colors.foreground, fontSize: 15 },
}));
