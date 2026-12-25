import { useTranslation } from "react-i18next";
import { ScrollView, Text, View } from "react-native";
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
      <Text style={styles.kicker}>{t("studio.yourTurn")}</Text>
      <Text style={styles.title}>{t("studio.yourTurnBlock", { host })}</Text>
      <Text style={styles.body}>{t("studio.yourTurnBlockHelp")}</Text>
      {chromeOpened ? <Text style={styles.body}>{t("studio.chromeNote")}</Text> : null}
      <View style={styles.actions}>
        <Button
          variant="default"
          onPress={onContinue}
          disabled={busy || !(checkClear || chromeOpened)}
          testID="clone-finished-check"
          style={styles.primary}
          textStyle={styles.primaryText}
        >
          {t("studio.finishedCheck")}
        </Button>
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
  selectedId,
  onOwn,
  onPick,
  onSend,
  onKeep,
  onContinue,
}: {
  picks: LineDesignOption[];
  before: string | null;
  selectedId: string | null;
  onOwn: (value: string) => void;
  onPick: (id: string) => void;
  onSend: () => void;
  onKeep: () => void;
  onContinue: () => void;
}) {
  const { t } = useTranslation();
  return (
    <ScrollView style={styles.picks} testID="clone-design-picks">
      {picks.map((option) => (
        <DesignPick
          key={option.id}
          option={option}
          before={before}
          beforeLabel={t("studio.before")}
          afterLabel={t("studio.after")}
          pickLabel={selectedId === option.id ? "Chosen" : t("studio.pick")}
          selected={selectedId === option.id}
          compact
          onPick={onPick}
        />
      ))}
      {selectedId ? (
        <Button variant="default" onPress={onContinue} testID="clone-build-this">
          Build this
        </Button>
      ) : null}
      <EditingTextInput
        initialValue=""
        onChangeText={onOwn}
        placeholder={t("studio.describeOwnChange")}
        style={styles.field}
        testID="clone-own-design"
        onSubmitEditing={onSend}
      />
      <Button variant="secondary" onPress={onSend} testID="clone-own-send">
        {t("studio.apply")}
      </Button>
      <Text style={styles.link} onPress={onKeep} testID="clone-keep-original">
        {t("studio.keepOriginal")}
      </Text>
    </ScrollView>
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
      <Text style={styles.title}>{run.pause ?? run.report ?? t("studio.failedBody")}</Text>
      <Text style={styles.body}>{t("studio.fixingBuild")}</Text>
      <View style={styles.actions}>
        <Button variant="secondary" onPress={onDetails} testID="clone-details">
          {t("studio.showDetails")}
        </Button>
        <Button variant="secondary" onPress={onDifferentUrl} testID="clone-different-url">
          {t("studio.tryElse")}
        </Button>
        <Button
          variant="default"
          onPress={onContinue}
          disabled={busy}
          testID="clone-retry"
          style={styles.primary}
          textStyle={styles.primaryText}
        >
          {t("studio.teamRetry")}
        </Button>
      </View>
      {details ? <Text style={styles.body}>{run.report ?? run.error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  turn: { gap: theme.spacing[3] },
  picks: { gap: theme.spacing[2], width: "100%", flex: 1 },
  title: { color: theme.colors.foreground, fontSize: 28 },
  kicker: { color: theme.colors.foreground, fontSize: 13, letterSpacing: 1.2 },
  link: { color: theme.colors.foreground, fontSize: 16, paddingVertical: 8 },
  primary: { backgroundColor: theme.colors.factoryAccent },
  primaryText: { color: theme.colors.factoryAccentForeground },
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
