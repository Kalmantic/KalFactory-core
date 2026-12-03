import type { PluginAgentConversationProps } from "@openkals/plugin";
import { useEffect, useId, useMemo } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { AgentConversationPanel } from "@/panels/agent-panel";
import { AgentConversationBeforeSubmitProvider } from "@/panels/agent-conversation-before-submit";
import { PaneProvider, usePaneContext } from "@/panels/pane-context";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { getActiveMessageSubmissions } from "@/composer/submission/model";
import { useSessionStore } from "@/stores/session-store";
import { CollapsiblePairControlsContext } from "@/pair-split/pair-controls-context";
import { COWORKER_WORKSPACE_PANEL_ID } from "@/utils/factory-owned-agent";
import {
  agentConversationBelongsToWorkspace,
  createEmbeddedAgentTimelineSourceId,
  publishEmbeddedAgentTimelineVisibility,
  resolveEmbeddedAgentInputState,
} from "./embedded-agent-conversation.shared";

/** Renders the host-owned composer in a plugin workspace panel for one local agent. */
export function EmbeddedAgentConversation({
  agentId,
  beforeSubmit,
  onInputStateChange,
  onSubmitResult,
}: PluginAgentConversationProps) {
  const pane = usePaneContext();
  const instanceId = useId();
  const isRetainedPanelActive = useRetainedPanelActive();
  const agent = useSessionStore((state) => {
    const session = state.sessions[pane.serverId];
    return session?.agents.get(agentId) ?? session?.agentDetails.get(agentId) ?? null;
  });
  const targetPane = useMemo(
    () => ({ ...pane, target: { kind: "agent" as const, agentId } }),
    [agentId, pane],
  );
  const queuedMessageCount = useSessionStore(
    (state) => state.sessions[pane.serverId]?.queuedMessages.get(agentId)?.length ?? 0,
  );
  const isSending = useSessionStore(
    (state) =>
      getActiveMessageSubmissions(state.sessions[pane.serverId]?.messageSubmissions.get(agentId))
        .length > 0,
  );
  const viewedTimelineSync = useSessionStore(
    (state) => state.sessions[pane.serverId]?.viewedTimelineSync ?? null,
  );
  const belongsToPanelWorkspace =
    agent !== null &&
    agentConversationBelongsToWorkspace({
      agentWorkspaceId: agent.workspaceId,
      panelWorkspaceId: pane.workspaceId,
    });
  const verifiedAgent = belongsToPanelWorkspace && agent.id === agentId;
  const timelineSourceId = useMemo(
    () =>
      createEmbeddedAgentTimelineSourceId({
        serverId: pane.serverId,
        workspaceId: pane.workspaceId,
        tabId: pane.tabId,
        agentId,
        instanceId,
      }),
    [agentId, instanceId, pane.serverId, pane.tabId, pane.workspaceId],
  );

  useEffect(() => {
    onInputStateChange?.(
      resolveEmbeddedAgentInputState({
        queuedMessageCount,
        isSending,
        verified: verifiedAgent,
      }),
    );
  }, [isSending, onInputStateChange, queuedMessageCount, verifiedAgent]);

  useEffect(
    () => () => {
      onInputStateChange?.({ queuedMessageCount: 0, isSending: false });
    },
    [onInputStateChange],
  );

  useEffect(
    () =>
      publishEmbeddedAgentTimelineVisibility({
        bridge: viewedTimelineSync,
        sourceId: timelineSourceId,
        agentId,
        active: isRetainedPanelActive,
        verified: verifiedAgent,
      }),
    [agentId, isRetainedPanelActive, timelineSourceId, verifiedAgent, viewedTimelineSync],
  );

  // Let AgentConversationPanel retain its normal loading and missing-agent states.
  // Once an agent resolves, never let a workspace panel talk to a different workspace.
  if (agent && !verifiedAgent) {
    return (
      <View style={styles.unavailable} accessibilityRole="alert">
        <Text style={styles.unavailableText}>This agent is not in this workspace.</Text>
      </View>
    );
  }

  return (
    <PaneProvider value={targetPane}>
      <AgentConversationBeforeSubmitProvider
        beforeSubmit={beforeSubmit}
        onSubmitResult={onSubmitResult}
        primaryActionTone="neutral"
      >
        <CollapsiblePairControlsContext.Provider
          value={
            pane.target.kind === "plugin" && pane.target.panelId === COWORKER_WORKSPACE_PANEL_ID
          }
        >
          <AgentConversationPanel />
        </CollapsiblePairControlsContext.Provider>
      </AgentConversationBeforeSubmitProvider>
    </PaneProvider>
  );
}

const styles = StyleSheet.create((theme) => ({
  unavailable: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: theme.spacing[4],
  },
  unavailableText: {
    color: theme.colors.foregroundMuted,
    textAlign: "center",
  },
}));
