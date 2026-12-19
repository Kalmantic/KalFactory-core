import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { Button } from "@/components/ui/button";
import { EditingTextInput } from "@/components/ui/text-input";
import type { LineDesignOption, LineRun } from "@/clone/preview";
import { DesignPick } from "./rows";

export function BlockedTurn({
  host,
  busy,
  checkClear,
  chromeOpened,
  onContinue,
  onChrome,
  onDifferentUrl,
}: {
  host: string;
  busy: boolean;
  checkClear: boolean;
  chromeOpened: boolean;
  onContinue: () => void;
  onChrome: () => void;
  onDifferentUrl: () => void;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.turn} testID="clone-your-turn">
      <Text style={styles.title}>{t("studio.yourTurnBlock", { host })}</Text>
      <Text style={styles.body}>{t("studio.yourTurnBlockHelp")}</Text>
      {chromeOpened ? <Text style={styles.body}>{t("studio.chromeNote")}</Text> : null}
      <View style={styles.actions}>
        {checkClear || chromeOpened ? (
          <Button
            variant="default"
            onPress={onContinue}
            disabled={busy}
            testID="clone-finished-check"
          >
            {t("studio.finishedCheck")}
          </Button>
        ) : null}
        <Button variant="secondary" onPress={onChrome} testID="clone-open-chrome">
          {t("studio.openChrome")}
        </Button>
        <Button variant="secondary" onPress={onDifferentUrl} testID="clone-different-url">
          {t("studio.differentUrl")}
        </Button>
      </View>
    </View>
  );
}

export function DesignTurn({
  picks,
  before,
  onOwn,
  onPick,
  onSend,
}: {
  picks: LineDesignOption[];
  before: string | null;
  onOwn: (value: string) => void;
  onPick: (id: string) => void;
  onSend: () => void;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.turn} testID="clone-design-picks">
      {picks.map((option) => (
        <DesignPick
          key={option.id}
          option={option}
          before={before}
          beforeLabel={t("studio.before")}
          afterLabel={t("studio.after")}
          pickLabel={t("studio.pick")}
          onPick={onPick}
        />
      ))}
      <Text style={styles.body}>{t("studio.describeOwn")}</Text>
      <EditingTextInput
        initialValue=""
        onChangeText={onOwn}
        placeholder={t("studio.describeOwn")}
        style={styles.field}
        testID="clone-own-design"
        onSubmitEditing={onSend}
      />
      <Button variant="secondary" onPress={onSend} testID="clone-own-send">
        {t("studio.useThis")}
      </Button>
    </View>
  );
}

export function FailedTurn({
  run,
  busy,
  details,
  onContinue,
  onDetails,
  onDifferentUrl,
}: {
  run: LineRun;
  busy: boolean;
  details: boolean;
  onContinue: () => void;
  onDetails: () => void;
  onDifferentUrl: () => void;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.turn} testID="clone-failed">
      <Text style={styles.title}>{t("studio.failedTitle")}</Text>
      <Text style={styles.body}>{run.pause ?? run.report ?? t("studio.failedBody")}</Text>
      <View style={styles.actions}>
        <Button variant="default" onPress={onContinue} disabled={busy} testID="clone-retry">
          {t("studio.teamRetry")}
        </Button>
        <Button variant="secondary" onPress={onDetails} testID="clone-details">
          {t("studio.showDetails")}
        </Button>
        <Button variant="secondary" onPress={onDifferentUrl} testID="clone-different-url">
          {t("studio.differentUrl")}
        </Button>
      </View>
      {details ? <Text style={styles.body}>{run.report ?? run.error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  turn: { gap: theme.spacing[3] },
  title: { color: theme.colors.foreground, fontSize: 28 },
  body: { color: theme.colors.foreground, fontSize: 16 },
  field: {
    color: theme.colors.foreground,
    fontSize: 16,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
    paddingVertical: theme.spacing[2],
  },
  actions: { alignItems: "flex-start", gap: theme.spacing[2] },
}));
