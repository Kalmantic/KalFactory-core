import { useCallback, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { ChevronDown, ChevronRight, Send } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { Theme } from "@/styles/theme";
import type { PairMessage } from "./envelope";

const ThemedSend = withUnistyles(Send);
const ThemedChevronDown = withUnistyles(ChevronDown);
const ThemedChevronRight = withUnistyles(ChevronRight);
const mutedColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

/**
 * What one paired agent sent the other, as the receiving chat shows it: who it is from and why,
 * the ask, and the sent text behind a disclosure so a whole session does not flood the chat.
 */
export function ReceivedPairCard({ message }: { message: PairMessage }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const toggle = useCallback(() => setOpen((current) => !current), []);
  const expanded = useMemo(() => ({ expanded: open }), [open]);
  const label = [
    t(`pairSplit.card.labels.${message.intent}`),
    ...(message.projectContext ? [t("pairSplit.card.withContext")] : []),
  ].join(" · ");
  return (
    <View style={styles.card} testID="pair-received-card">
      <View style={styles.from}>
        <ThemedSend size={13} uniProps={mutedColor} />
        <Text style={styles.fromText}>
          <Text style={styles.fromName}>
            {t(`pairSplit.card.from.${message.kind}`, { name: message.from })}
          </Text>
          {` · ${label}`}
        </Text>
      </View>
      <Text style={styles.ask}>{message.ask}</Text>
      <Pressable
        onPress={toggle}
        accessibilityRole="button"
        accessibilityState={expanded}
        style={styles.disclosure}
        testID="pair-received-toggle"
      >
        {open ? (
          <ThemedChevronDown size={14} uniProps={mutedColor} />
        ) : (
          <ThemedChevronRight size={14} uniProps={mutedColor} />
        )}
        <Text style={styles.disclosureText}>
          {open ? t("pairSplit.card.hide") : t(`pairSplit.card.show.${message.kind}`)}
        </Text>
      </Pressable>
      {open ? (
        <Text style={styles.quoted} selectable testID="pair-received-body">
          {message.body}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: { gap: theme.spacing[2], minWidth: 0 },
  from: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  fromText: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm, flexShrink: 1 },
  fromName: { color: theme.colors.foreground, fontWeight: theme.fontWeight.medium },
  ask: { color: theme.colors.foreground, fontSize: theme.fontSize.base },
  disclosure: { flexDirection: "row", alignItems: "center", gap: theme.spacing[1] },
  disclosureText: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  quoted: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    paddingLeft: theme.spacing[3],
    borderLeftWidth: 2,
    borderLeftColor: theme.colors.border,
  },
}));
