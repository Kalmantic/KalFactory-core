import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { initials } from "./team-member";

export function TeamAvatar({
  name,
  active,
  tone = "settings",
}: {
  name: string;
  active?: boolean;
  tone?: "settings" | "studio";
}) {
  const idle = tone === "studio" ? styles.avatarStudio : styles.avatar;
  return (
    <View style={active ? styles.avatarOn : idle}>
      <Text style={active ? styles.initialOn : styles.initial}>{initials(name)}</Text>
    </View>
  );
}

interface StripMember {
  id: string;
  name: string;
  active?: boolean;
}

/** Small pipeline of monograms, in the order the team works. */
export function TeamStrip({
  members,
  testID,
  tone = "settings",
}: {
  members: StripMember[];
  testID: string;
  tone?: "settings" | "studio";
}) {
  return (
    <View style={styles.strip} testID={testID}>
      {members.map((member, index) => (
        <View key={member.id} style={styles.step}>
          {index > 0 ? <View style={styles.line} /> : null}
          <TeamAvatar name={member.name} active={member.active} tone={tone} />
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  strip: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    alignSelf: "stretch",
    width: "100%",
    gap: theme.spacing[1],
  },
  step: { flexDirection: "row", alignItems: "center", gap: theme.spacing[1] },
  line: {
    width: 10,
    height: 1,
    backgroundColor: theme.colors.border,
  },
  avatar: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surface2,
  },
  avatarStudio: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.factoryPanel,
  },
  avatarOn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.factoryAccent,
  },
  initial: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  initialOn: {
    color: theme.colors.factoryAccentForeground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
}));
