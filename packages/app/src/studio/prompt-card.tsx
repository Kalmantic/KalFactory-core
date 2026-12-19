import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { Button } from "@/components/ui/button";
import { EditingTextInput } from "@/components/ui/text-input";
import { HoldToTalk } from "@/clone/talk";
import { DropHint } from "./drop";
import type { ReadinessGap } from "./types";

export function PromptCard({
  gap,
  promptKey,
  busy,
  onPrompt,
  onMake,
  onSpeak,
  onModel,
  onSaveModel,
  onInstallAgy,
  onRecheck,
  onDrop,
}: {
  gap: ReadinessGap | null;
  promptKey: string;
  busy: boolean;
  onPrompt: (value: string) => void;
  onMake: () => void;
  onSpeak: (value: string) => void;
  onModel: (value: string) => void;
  onSaveModel: () => void;
  onInstallAgy: () => void;
  onRecheck: () => void;
  onDrop: (note: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.prompt}>
      <Text style={styles.title}>{t("studio.prompt")}</Text>
      <Text style={styles.note}>{t("studio.local")}</Text>
      {gap ? (
        <View style={styles.gap} testID="studio-gap">
          <Text style={styles.note}>{gap.message}</Text>
          {gap.action === "install-agy" ? (
            <Button variant="default" onPress={onInstallAgy} testID="studio-install-agy">
              {t("studio.installAgy")}
            </Button>
          ) : null}
          {gap.action === "install-node" || gap.action === "sign-in-agy" ? (
            <Text style={styles.link} onPress={onRecheck} testID="studio-recheck">
              {t("studio.checkAgain")}
            </Text>
          ) : null}
          {gap.action === "sign-in-agy" ||
          gap.action === "set-model" ||
          gap.action === "install-agy" ? (
            <View style={styles.row}>
              <EditingTextInput
                initialValue=""
                onChangeText={onModel}
                placeholder={t("studio.modelAddress")}
                autoCapitalize="none"
                style={styles.field}
                testID="studio-model-url"
              />
              <Button variant="default" onPress={onSaveModel} testID="studio-save-model">
                {t("studio.saveModel")}
              </Button>
            </View>
          ) : null}
        </View>
      ) : (
        <View style={styles.row}>
          <EditingTextInput
            key={promptKey}
            initialValue=""
            onChangeText={onPrompt}
            placeholder={t("studio.field")}
            autoCapitalize="none"
            style={styles.field}
            testID="studio-prompt"
            onSubmitEditing={onMake}
          />
          <Button variant="default" onPress={onMake} disabled={busy} testID="studio-make">
            {t("studio.make")}
          </Button>
          <HoldToTalk onText={onSpeak} />
        </View>
      )}
      <DropHint label={t("studio.dropHint")} onDrop={onDrop} />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  title: {
    fontFamily: theme.fontFamily.display,
    fontSize: theme.fontSize["2xl"],
    color: theme.colors.foreground,
  },
  note: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  link: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    paddingVertical: theme.spacing[2],
  },
  prompt: { gap: theme.spacing[2], maxWidth: 720 },
  gap: { gap: theme.spacing[2] },
  row: { flexDirection: "row", gap: theme.spacing[2], alignItems: "center", flexWrap: "wrap" },
  field: {
    flexGrow: 1,
    minWidth: 240,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.lg,
    paddingVertical: theme.spacing[2],
  },
}));
