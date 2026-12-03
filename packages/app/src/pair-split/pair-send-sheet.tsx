import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import {
  buildPairMessageText,
  canSendPairMessage,
  PAIR_INTENTS,
  PAIR_INTENT_ASK,
  pairAsk,
  type PairIntent,
} from "./envelope";
import type { PendingPairSend } from "./pair-context";
import { sendPairText } from "./send";

const PREVIEW_LINES = 4;

/** Asks how to send something across: for an opinion, a review, an argument against, or a job. */
export function PairSendSheet({
  serverId,
  fromName,
  to,
  pending,
  onClose,
  onError,
  onNotice,
}: {
  serverId: string;
  fromName: string;
  to: { agentId: string; name: string };
  pending: PendingPairSend;
  onClose: () => void;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
}) {
  const { t } = useTranslation();
  const [intent, setIntent] = useState<PairIntent>("opinion");
  const [note, setNote] = useState("");
  const [projectContext, setProjectContext] = useState(true);
  const [sending, setSending] = useState(false);
  const header = useMemo<SheetHeader>(
    () => ({ title: t("pairSplit.send.title", { name: to.name }) }),
    [t, to.name],
  );
  const intents = useMemo(
    () =>
      PAIR_INTENTS.map((value) => ({
        value,
        label: t(`pairSplit.send.intents.${value}`),
        testID: `pair-send-intent-${value}`,
      })),
    [t],
  );
  const canSend = canSendPairMessage(intent, note, pending.body) && !sending;
  const send = useCallback(async () => {
    setSending(true);
    try {
      const outcome = await sendPairText({
        serverId,
        toAgentId: to.agentId,
        text: buildPairMessageText({
          from: fromName,
          kind: pending.kind,
          intent,
          ask: pairAsk(intent, note),
          body: pending.body,
          projectContext,
        }),
      });
      onNotice(
        t(outcome === "queued" ? "pairSplit.send.queued" : "pairSplit.send.sent", {
          name: to.name,
        }),
      );
      onClose();
    } catch (error) {
      onError(
        `${t("pairSplit.send.failed", { name: to.name })}: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      setSending(false);
    }
  }, [
    fromName,
    intent,
    note,
    onClose,
    onError,
    onNotice,
    pending,
    projectContext,
    serverId,
    t,
    to,
  ]);
  const footer = useMemo(
    () => (
      <Button variant="default" onPress={send} disabled={!canSend} testID="pair-send-submit">
        {t("pairSplit.send.send")}
      </Button>
    ),
    [canSend, send, t],
  );
  return (
    <AdaptiveModalSheet
      header={header}
      visible
      onClose={onClose}
      footer={footer}
      desktopMaxWidth={520}
      testID="pair-send-sheet"
    >
      <View style={styles.body}>
        <Text style={styles.kind}>{t(`pairSplit.send.sending.${pending.kind}`)}</Text>
        <Text style={styles.preview} numberOfLines={PREVIEW_LINES}>
          {pending.body}
        </Text>
        <SegmentedControl options={intents} value={intent} onValueChange={setIntent} />
        <FormTextInput
          initialValue=""
          onChangeText={setNote}
          multiline
          minimumRows={2}
          placeholder={
            intent === "instruct"
              ? t("pairSplit.send.instructPlaceholder", { name: to.name })
              : PAIR_INTENT_ASK[intent]
          }
          accessibilityLabel={t("pairSplit.send.note")}
          testID="pair-send-note"
        />
        <View style={styles.contextRow}>
          <Text style={styles.contextLabel}>{t("pairSplit.send.projectContext")}</Text>
          <Switch
            value={projectContext}
            onValueChange={setProjectContext}
            accessibilityLabel={t("pairSplit.send.projectContext")}
            testID="pair-send-context"
          />
        </View>
      </View>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.spacing[3] },
  kind: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  preview: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  contextRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[3],
  },
  contextLabel: { color: theme.colors.foreground, fontSize: theme.fontSize.sm, flexShrink: 1 },
}));
