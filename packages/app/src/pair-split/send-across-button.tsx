import { memo, useCallback } from "react";
import { Pressable, type StyleProp, type ViewStyle } from "react-native";
import { Send } from "lucide-react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { ICON_SIZE } from "@/styles/theme";
import { usePair } from "./pair-context";

/**
 * Sends a message to the paired agent. It sits beside the copy button under a message and is
 * there only in a paired pane, so an unpaired chat looks as it always did.
 */
export const SendAcrossButton = memo(function SendAcrossButton({
  getContent,
  containerStyle,
}: {
  getContent: () => string;
  containerStyle?: StyleProp<ViewStyle>;
}) {
  const { t } = useTranslation();
  const pair = usePair();
  const send = useCallback(() => {
    const body = getContent().trim();
    if (body) pair?.requestSend({ kind: "message", body });
  }, [getContent, pair]);
  if (!pair) return null;
  return (
    <Pressable
      onPress={send}
      style={[styles.container, containerStyle]}
      accessibilityRole="button"
      accessibilityLabel={t("pairSplit.send.title", { name: pair.partner.name })}
      testID="pair-send-across"
    >
      {({ hovered }: { hovered?: boolean }) => (
        <Send size={ICON_SIZE.sm} color={hovered ? styles.iconHovered.color : styles.icon.color} />
      )}
    </Pressable>
  );
});

const styles = StyleSheet.create((theme) => ({
  container: {
    alignSelf: "flex-start",
    padding: theme.spacing[2],
    paddingTop: 0,
    marginTop: theme.spacing[2],
  },
  icon: { color: theme.colors.foregroundMuted },
  iconHovered: { color: theme.colors.foreground },
}));
