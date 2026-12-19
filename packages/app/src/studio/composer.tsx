import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { Button } from "@/components/ui/button";
import { EditingTextInput } from "@/components/ui/text-input";
import { HoldToTalk } from "@/clone/talk";

/** The one input on Ask and on Done. Enter sends. */
export function FactoryComposer({
  fieldKey,
  placeholder,
  action,
  busy,
  testID,
  onChange,
  onSend,
  onSpeak,
}: {
  fieldKey: string;
  placeholder: string;
  action: string;
  busy: boolean;
  testID: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onSpeak: (value: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.dock} testID={`${testID}-dock`}>
      <EditingTextInput
        key={fieldKey}
        initialValue=""
        onChangeText={onChange}
        placeholder={placeholder}
        autoCapitalize="none"
        style={styles.field}
        testID={testID}
        onSubmitEditing={onSend}
      />
      <HoldToTalk onText={onSpeak} />
      <Button variant="default" onPress={onSend} disabled={busy} testID={`${testID}-send`}>
        {action || t("studio.make")}
      </Button>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  dock: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface1,
  },
  field: {
    flex: 1,
    minWidth: 180,
    color: theme.colors.foreground,
    fontSize: 16,
    paddingVertical: theme.spacing[2],
  },
}));
