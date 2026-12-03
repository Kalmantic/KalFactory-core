import React, { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import type { PluginResourceComposerAttachment } from "./model";
import { resourcePreviewText } from "./preview";

export function PluginResourcePreview({
  attachment,
  onClose,
  onOpenOriginal,
}: {
  attachment: PluginResourceComposerAttachment | null;
  onClose: () => void;
  onOpenOriginal: (url: string) => void;
}) {
  const { t } = useTranslation();
  const header = useMemo(
    () => ({ title: attachment?.item.identifier ?? "", subtitle: attachment?.item.title }),
    [attachment],
  );
  const handleOpenOriginal = useCallback(() => {
    if (attachment) onOpenOriginal(attachment.item.url);
  }, [attachment, onOpenOriginal]);
  if (!attachment) return null;
  const body = resourcePreviewText(attachment.item.text);
  return (
    <AdaptiveModalSheet visible onClose={onClose} header={header} testID="plugin-resource-preview">
      <View style={styles.content}>
        <Text style={styles.caption}>{attachment.sourceTitle}</Text>
        <Text selectable style={styles.caption}>
          {attachment.item.url}
        </Text>
        <Text style={styles.caption}>{t("composer.attachments.readOnlySnapshot")}</Text>
        <Text selectable testID="plugin-resource-preview-text" style={styles.body}>
          {body.text || t("composer.attachments.emptySnapshot")}
        </Text>
        {body.truncated ? (
          <Text style={styles.caption}>{t("composer.attachments.snapshotTruncated")}</Text>
        ) : null}
        <Button variant="secondary" onPress={handleOpenOriginal}>
          {t("composer.attachments.openOriginal")}
        </Button>
      </View>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { gap: theme.spacing[3] },
  caption: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  body: { color: theme.colors.foreground, fontSize: theme.fontSize.base },
}));
