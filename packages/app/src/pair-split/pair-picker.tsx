import { useCallback, useEffect, useMemo } from "react";
import { Pressable, Text, View, type PressableStateCallbackType } from "react-native";
import { Bot, Plus, Unlink } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { supportsDesktopPaneSplits, useIsCompactFormFactor } from "@/constants/layout";
import { generateDraftId } from "@/stores/draft-keys";
import { useSessionStore } from "@/stores/session-store";
import { findPaneContainingTab, useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { resolveAgentTabLabel } from "@/panels/agent-tab-identity";
import type { Theme } from "@/styles/theme";
import { openPairInLayout } from "./open-pair";
import { coworkerTabName, tabAgentBelongsToWorkspace, workspaceTabAgentId } from "./tab-agent";
import { usePairPickerStore } from "./picker-store";
import { canAddPair, pairedAgentIds, partnerOf } from "./state";
import { usePairSplitStore } from "./store";

const ThemedBot = withUnistyles(Bot);
const ThemedPlus = withUnistyles(Plus);
const ThemedUnlink = withUnistyles(Unlink);
const mutedColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

function rowStyle({ pressed, hovered }: PressableStateCallbackType & { hovered?: boolean }) {
  return [styles.row, (pressed || Boolean(hovered)) && styles.rowActive];
}

/**
 * Chooses who an agent pairs with: another agent already open in the workspace, or a new one.
 * Mounted once by the workspace screen; an agent tab's menu opens it through the picker store.
 */
export function PairPicker({
  serverId,
  workspaceKey,
}: {
  serverId: string;
  workspaceKey: string | null;
}) {
  return workspaceKey ? (
    <WorkspacePairPicker serverId={serverId} workspaceKey={workspaceKey} />
  ) : null;
}

function WorkspacePairPicker({
  serverId,
  workspaceKey,
}: {
  serverId: string;
  workspaceKey: string;
}) {
  const { t } = useTranslation();
  // Where panes cannot split (phones, native), the pair is two tabs of the one pane.
  const isCompact = useIsCompactFormFactor();
  const sideBySide = !isCompact && supportsDesktopPaneSplits();
  const agentId = usePairPickerStore((state) => state.agentId);
  const close = usePairPickerStore((state) => state.close);
  const pairs = usePairSplitStore((state) => state.pairs);
  const maxPairs = usePairSplitStore((state) => state.maxPairsPerWorkspace);
  const pair = usePairSplitStore((state) => state.pair);
  const unpair = usePairSplitStore((state) => state.unpair);
  const pendingDraft = usePairSplitStore((state) => state.pendingDraft);
  const setPendingDraft = usePairSplitStore((state) => state.setPendingDraft);
  const reconcile = usePairSplitStore((state) => state.reconcile);
  const layout = useWorkspaceLayoutStore((state) => state.layoutByWorkspace[workspaceKey]);
  const agents = useSessionStore((state) => state.sessions[serverId]?.agents);
  const tabs = useMemo(
    () => (layout ? useWorkspaceLayoutStore.getState().getWorkspaceTabs(workspaceKey) : []),
    [layout, workspaceKey],
  );
  const openAgentIds = useMemo(
    () =>
      tabs.flatMap((tab) => {
        const id = workspaceTabAgentId(tab.target);
        return id &&
          tabAgentBelongsToWorkspace(
            tab.target,
            agents?.get(id),
            workspaceKey.slice(serverId.length + 1),
          )
          ? [id]
          : [];
      }),
    [tabs, agents, serverId, workspaceKey],
  );

  // A pair lasts while both agents have a tab here and neither is archived.
  useEffect(() => {
    if (!agents) return;
    const present = new Set(
      openAgentIds.filter((id) => agents.get(id) && !agents.get(id)!.archivedAt),
    );
    reconcile(workspaceKey, present);
  }, [agents, openAgentIds, reconcile, workspaceKey]);

  // "A new agent" opens a draft beside the first agent; the pair forms once it has started.
  useEffect(() => {
    if (!pendingDraft || pendingDraft.workspaceKey !== workspaceKey) return;
    const tab = tabs.find((candidate) => candidate.tabId === pendingDraft.draftTabId);
    if (!tab) {
      setPendingDraft(null);
      return;
    }
    const id = workspaceTabAgentId(tab.target);
    if (!id || !openAgentIds.includes(id)) return;
    pair(workspaceKey, pendingDraft.leftAgentId, id);
    setPendingDraft(null);
  }, [openAgentIds, pair, pendingDraft, setPendingDraft, tabs, workspaceKey]);

  const name = useCallback(
    (id: string) => {
      const agent = agents?.get(id);
      return (
        coworkerTabName(
          tabs.find((tab) => workspaceTabAgentId(tab.target) === id)?.target ?? {
            kind: "agent",
            agentId: id,
          },
        ) ??
        (agent ? resolveAgentTabLabel(agent.title ?? null, agent.cwd ?? null) : null) ??
        t("pairSplit.agent")
      );
    },
    [agents, tabs, t],
  );
  const partnerId = agentId ? partnerOf(pairs, workspaceKey, agentId) : null;
  // An agent is in one pair at a time: only agents not yet paired are offered.
  const paired = useMemo(() => pairedAgentIds(pairs, workspaceKey), [pairs, workspaceKey]);
  const atLimit = !canAddPair(pairs, workspaceKey, maxPairs);
  const others = useMemo(
    () =>
      agentId ? [...new Set(openAgentIds)].filter((id) => id !== agentId && !paired.has(id)) : [],
    [agentId, openAgentIds, paired],
  );

  const pairWith = useCallback(
    (otherAgentId: string) => {
      if (!agentId) return;
      pair(workspaceKey, agentId, otherAgentId);
      // The store refuses a pair past the limit or with an agent already paired.
      if (partnerOf(usePairSplitStore.getState().pairs, workspaceKey, agentId) !== otherAgentId) {
        close();
        return;
      }
      openPairInLayout(useWorkspaceLayoutStore, {
        workspaceKey,
        leftAgentId: agentId,
        rightAgentId: otherAgentId,
        sideBySide,
      });
      close();
    },
    [agentId, close, pair, sideBySide, workspaceKey],
  );
  const pairWithNew = useCallback(() => {
    if (!agentId) return;
    const store = useWorkspaceLayoutStore.getState();
    const leftTab = store
      .getWorkspaceTabs(workspaceKey)
      .find((tab) => workspaceTabAgentId(tab.target) === agentId);
    const root = store.layoutByWorkspace[workspaceKey]?.root;
    const leftPane = leftTab && root ? findPaneContainingTab(root, leftTab.tabId) : null;
    const paneId =
      sideBySide && leftPane
        ? store.splitPaneEmpty(workspaceKey, { targetPaneId: leftPane.id, position: "right" })
        : null;
    const draftTabId = store.openTab({
      workspaceKey,
      target:
        leftTab?.target.kind === "plugin" && leftTab.target.context === "workspace"
          ? {
              ...leftTab.target,
              panelContext: { view: "chooser", resourceId: `coworker_${generateDraftId()}` },
            }
          : { kind: "draft", draftId: generateDraftId() },
      intent: "new",
      ...(paneId ? { placement: { mode: "pane" as const, paneId } } : {}),
    });
    if (draftTabId) setPendingDraft({ workspaceKey, leftAgentId: agentId, draftTabId });
    close();
  }, [agentId, close, setPendingDraft, sideBySide, workspaceKey]);
  const handleUnpair = useCallback(() => {
    if (agentId) unpair(workspaceKey, agentId);
    close();
  }, [agentId, close, unpair, workspaceKey]);

  const header = useMemo<SheetHeader>(
    () => ({ title: t("pairSplit.picker.title", { name: agentId ? name(agentId) : "" }) }),
    [agentId, name, t],
  );
  return (
    <AdaptiveModalSheet
      header={header}
      visible={agentId !== null}
      onClose={close}
      desktopMaxWidth={440}
      testID="pair-picker"
    >
      <View style={styles.list}>
        <Text style={styles.hint}>{t("pairSplit.picker.subtitle")}</Text>
        {partnerId ? (
          <Pressable style={rowStyle} onPress={handleUnpair} testID="pair-picker-unpair">
            <ThemedUnlink size={16} uniProps={mutedColor} />
            <Text style={styles.rowLabel}>
              {t("pairSplit.picker.unpair", { name: name(partnerId) })}
            </Text>
          </Pressable>
        ) : null}
        {!partnerId && atLimit ? (
          <Text style={styles.limit} testID="pair-picker-limit">
            {t("pairSplit.picker.limitReached", { count: maxPairs })}
          </Text>
        ) : null}
        {!partnerId && !atLimit ? (
          <>
            {others.map((id) => (
              <PairPickerAgentRow key={id} agentId={id} label={name(id)} onPick={pairWith} />
            ))}
            <Pressable style={rowStyle} onPress={pairWithNew} testID="pair-picker-new">
              <ThemedPlus size={16} uniProps={mutedColor} />
              <Text style={styles.rowLabel}>
                {tabs.some(
                  (tab) =>
                    workspaceTabAgentId(tab.target) === agentId && tab.target.kind === "plugin",
                )
                  ? "A new coworker"
                  : t("pairSplit.picker.newAgent")}
              </Text>
            </Pressable>
          </>
        ) : null}
      </View>
    </AdaptiveModalSheet>
  );
}

function PairPickerAgentRow({
  agentId,
  label,
  onPick,
}: {
  agentId: string;
  label: string;
  onPick: (agentId: string) => void;
}) {
  const pick = useCallback(() => onPick(agentId), [agentId, onPick]);
  return (
    <Pressable style={rowStyle} onPress={pick} testID={`pair-picker-agent-${agentId}`}>
      <ThemedBot size={16} uniProps={mutedColor} />
      <Text style={styles.rowLabel} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create((theme) => ({
  list: { gap: theme.spacing[1] },
  hint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    paddingHorizontal: theme.spacing[2],
    paddingBottom: theme.spacing[2],
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
  },
  limit: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[2],
  },
  rowActive: { backgroundColor: theme.colors.surface2 },
  rowLabel: { color: theme.colors.foreground, fontSize: theme.fontSize.base, flexShrink: 1 },
}));
