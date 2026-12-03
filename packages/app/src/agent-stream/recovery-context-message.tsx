import { memo, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { RefreshCw } from "lucide-react-native";
import { ExpandableBadge } from "@/components/message";

/** Internal handoff instructions stay inspectable without taking over the chat. */
export const RecoveryContextMessage = memo(function RecoveryContextMessage({
  message,
}: {
  message: string;
}) {
  const { t } = useTranslation();
  const [isExpanded, setIsExpanded] = useState(false);
  const toggle = useCallback(() => setIsExpanded((expanded) => !expanded), []);
  const renderDetails = useCallback(
    () => (
      <Text selectable style={styles.details} testID="recovery-context-content">
        {message}
      </Text>
    ),
    [message],
  );

  return (
    <ExpandableBadge
      testID="recovery-context-message"
      label={t("message.recoveryDetails")}
      icon={RefreshCw}
      isExpanded={isExpanded}
      onToggle={toggle}
      renderDetails={renderDetails}
    />
  );
});

const styles = StyleSheet.create((theme) => ({
  details: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontFamily: theme.fontFamily.ui,
  },
}));
