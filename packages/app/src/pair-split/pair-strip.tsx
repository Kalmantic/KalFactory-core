import { useCallback, useContext, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Columns2, ChevronDown, ChevronUp } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import type { Theme } from "@/styles/theme";
import { usePair } from "./pair-context";
import type { PairSendTarget } from "./state";
import { usePairSplitStore } from "./store";
import { workspaceTabAgentId } from "./tab-agent";
import { CollapsiblePairControlsContext } from "./pair-controls-context";

const ThemedColumns = withUnistyles(Columns2);
const mutedColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

/**
 * The one line a paired agent shows above its composer: who it is paired with, who the composer
 * sends to, and the two pair actions. An agent that is not paired shows nothing.
 */
export function PairStrip() {
  const { t } = useTranslation();
  const pair = usePair();
  const collapsible = useContext(CollapsiblePairControlsContext);
  const [expanded, setExpanded] = useState(false);
  const expansionState = useMemo(() => ({ expanded }), [expanded]);
  const toggleExpanded = useCallback(() => setExpanded((value) => !value), []);
  const target = usePairSplitStore((state) =>
    pair ? (state.sendTargetByAgent[pair.agentId] ?? "self") : "self",
  );
  const setSendTarget = usePairSplitStore((state) => state.setSendTarget);
  const unpair = usePairSplitStore((state) => state.unpair);
  const options = useMemo(
    () =>
      pair
        ? [
            { value: "self" as const, label: pair.selfName, testID: "pair-send-to-self" },
            { value: "partner" as const, label: pair.partner.name, testID: "pair-send-to-partner" },
            {
              value: "both" as const,
              label: t("pairSplit.strip.both"),
              testID: "pair-send-to-both",
            },
          ]
        : [],
    [pair, t],
  );
  const changeTarget = useCallback(
    (next: PairSendTarget) => {
      if (pair) setSendTarget(pair.agentId, next);
    },
    [pair, setSendTarget],
  );
  const showPartner = useCallback(() => {
    if (!pair) return;
    const layout = useWorkspaceLayoutStore.getState();
    const tab = layout
      .getWorkspaceTabs(pair.workspaceKey)
      .find((candidate) => workspaceTabAgentId(candidate.target) === pair.partner.agentId);
    if (tab) layout.focusTab(pair.workspaceKey, tab.tabId);
  }, [pair]);
  const handleUnpair = useCallback(() => {
    if (pair) unpair(pair.workspaceKey, pair.agentId);
  }, [pair, unpair]);
  const sendSession = useCallback(() => void pair?.requestSendSession(), [pair]);
  if (!pair) return null;
  return (
    <View style={styles.strip} testID="pair-strip">
      <Pressable
        onPress={showPartner}
        accessibilityRole="button"
        accessibilityLabel={t("pairSplit.strip.show", { name: pair.partner.name })}
        style={styles.partner}
        testID="pair-strip-partner"
      >
        <ThemedColumns size={14} uniProps={mutedColor} />
        <Text style={styles.partnerLabel} numberOfLines={1}>
          {t("pairSplit.strip.pairedWith", { name: pair.partner.name })}
        </Text>
      </Pressable>
      {collapsible ? (
        <Button
          accessibilityLabel="Pair options"
          accessibilityState={expansionState}
          aria-expanded={expanded}
          variant="ghost"
          size="sm"
          leftIcon={expanded ? ChevronUp : ChevronDown}
          onPress={toggleExpanded}
          testID="pair-options"
        />
      ) : null}
      {collapsible && !expanded && target !== "self" ? (
        <Text style={styles.partnerLabel}>
          {t("pairSplit.strip.sendTo")}{" "}
          {target === "both" ? t("pairSplit.strip.both") : pair.partner.name}
        </Text>
      ) : null}
      {!collapsible || expanded ? (
        <>
          <View style={styles.sendTo}>
            <Text style={styles.sendToLabel}>{t("pairSplit.strip.sendTo")}</Text>
            <SegmentedControl
              options={options}
              value={target}
              onValueChange={changeTarget}
              size="sm"
              wrap
              testID="pair-send-to"
            />
          </View>
          <View style={styles.actions}>
            <Button variant="ghost" size="sm" onPress={sendSession} testID="pair-send-session">
              {t("pairSplit.strip.sendSession")}
            </Button>
            <Button variant="ghost" size="sm" onPress={handleUnpair} testID="pair-unpair">
              {t("pairSplit.strip.unpair")}
            </Button>
          </View>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  strip: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: theme.spacing[3],
    rowGap: theme.spacing[1],
    paddingHorizontal: theme.spacing[4],
    paddingTop: theme.spacing[2],
  },
  partner: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    flexShrink: 1,
    minWidth: 0,
  },
  partnerLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    flexShrink: 1,
  },
  sendTo: {
    flexDirection: "column",
    alignItems: "flex-start",
    gap: theme.spacing[1],
    flexShrink: 1,
    minWidth: 0,
    maxWidth: "100%",
  },
  sendToLabel: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  actions: { flexDirection: "row", alignItems: "center", marginLeft: "auto" },
}));
