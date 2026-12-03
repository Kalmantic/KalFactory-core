import { memo, useCallback, useState } from "react";
import { Text } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import type { AgentMessageAuthor } from "@openkals/protocol/multiplayer/message-author";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { personInitial } from "./person-presentation";

export const MessageAuthorBadge = memo(function MessageAuthorBadge({
  author,
  visible,
  pending,
}: {
  author?: AgentMessageAuthor;
  visible?: boolean;
  pending: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const showDetails = useCallback(() => setOpen(true), []);
  if (!visible || pending) return null;
  let label = t("message.authorship.notRecorded");
  if (author?.kind === "agent") {
    label = t("message.authorship.agent", { name: author.label });
  } else if (author) {
    label = t("message.authorship.from", { name: author.email ?? author.label });
  }
  return (
    <Tooltip enabledOnMobile open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="xs"
          style={styles.avatar}
          textStyle={styles.initial}
          accessibilityLabel={label}
          onLongPress={showDetails}
          hitSlop={10}
          testID="message-author"
        >
          {personInitial(author?.label ?? "?")}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" testID="message-author-tooltip">
        <Text style={styles.label}>{label}</Text>
      </TooltipContent>
    </Tooltip>
  );
});

const styles = StyleSheet.create((theme) => ({
  avatar: {
    width: 24,
    height: 24,
    minHeight: 24,
    paddingHorizontal: 0,
    paddingVertical: 0,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface3,
    marginRight: theme.spacing[2],
    marginTop: theme.spacing[3],
    flexShrink: 0,
  },
  initial: {
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  label: {
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
  },
}));
