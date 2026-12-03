import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { isWeb } from "@/constants/platform";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { usePair } from "./pair-context";
import { pairColorOf } from "./pair-colors";
import type { PairColorSlot } from "./state";
import { usePairColorSlot } from "./store";

/**
 * The soft edge around a paired agent's chat pane, in its pair's colour. It sits over the pane
 * and takes no touches. A pane that is not paired draws nothing.
 */
export function PairPaneEdge() {
  const pair = usePair();
  if (!pair) return null;
  return <View pointerEvents="none" style={styles.paneEdge(pair.color)} testID="pair-pane-edge" />;
}

/**
 * The pair's colour on an agent tab: an underline on a desktop tab chip, a short bar after the
 * label in the phone tab list. Tabs of agents that are not paired draw nothing.
 */
export function PairTabMark({
  serverId,
  workspaceId,
  agentId,
  variant,
}: {
  serverId: string;
  workspaceId: string;
  agentId: string;
  variant: "underline" | "inline";
}) {
  const workspaceKey = buildWorkspaceTabPersistenceKey({ serverId, workspaceId });
  const slot = usePairColorSlot(workspaceKey, agentId);
  if (slot === null) return null;
  return <PairMark slot={slot} variant={variant} testID={`pair-tab-mark-${agentId}`} />;
}

export function PairMark({
  slot,
  variant,
  testID,
}: {
  slot: PairColorSlot;
  variant: "underline" | "inline";
  testID?: string;
}) {
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={variant === "underline" ? styles.underline(slot) : styles.inline(slot)}
      testID={testID}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  // A hairline in the pair's colour with a faint inner glow on web; native draws the hairline.
  paneEdge: (slot: PairColorSlot) => {
    const color = pairColorOf(theme, slot);
    return {
      position: "absolute",
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      zIndex: 1,
      ...(isWeb
        ? { boxShadow: `inset 0 0 0 1px ${color.edge}, inset 0 0 24px ${color.glow}` }
        : { borderWidth: theme.borderWidth[1], borderColor: color.edge }),
    };
  },
  underline: (slot: PairColorSlot) => ({
    position: "absolute",
    left: theme.spacing[2],
    right: theme.spacing[2],
    bottom: 1,
    height: 2,
    borderRadius: theme.borderRadius.full,
    backgroundColor: pairColorOf(theme, slot).mark,
  }),
  inline: (slot: PairColorSlot) => ({
    width: 10,
    height: 3,
    flexShrink: 0,
    borderRadius: theme.borderRadius.full,
    backgroundColor: pairColorOf(theme, slot).mark,
  }),
}));
