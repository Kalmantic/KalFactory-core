import { normalizeWorkspaceOpaqueId } from "@/utils/workspace-identity";

interface EmbeddedTimelineVisibilityBridge {
  replaceVisibleAgentIds(sourceId: string, agentIds: string[]): void;
}

export function agentConversationBelongsToWorkspace(input: {
  agentWorkspaceId: string | null | undefined;
  panelWorkspaceId: string;
}): boolean {
  return (
    normalizeWorkspaceOpaqueId(input.agentWorkspaceId) ===
    normalizeWorkspaceOpaqueId(input.panelWorkspaceId)
  );
}

export function createEmbeddedAgentTimelineSourceId(input: {
  serverId: string;
  workspaceId: string;
  tabId: string;
  agentId: string;
  instanceId: string;
}): string {
  return `embedded-agent-conversation:${input.serverId}:${input.workspaceId}:${input.tabId}:${input.agentId}:${input.instanceId}`;
}

export function resolveEmbeddedAgentInputState(input: {
  queuedMessageCount: number;
  isSending: boolean;
  verified: boolean;
}): { queuedMessageCount: number; isSending: boolean } {
  if (!input.verified) {
    return { queuedMessageCount: 0, isSending: false };
  }
  return {
    queuedMessageCount: input.queuedMessageCount,
    isSending: input.isSending,
  };
}

/** Publishes an embedded conversation to the existing selective timeline bridge. */
export function publishEmbeddedAgentTimelineVisibility(input: {
  bridge: EmbeddedTimelineVisibilityBridge | null;
  sourceId: string;
  agentId: string;
  active: boolean;
  verified: boolean;
}): () => void {
  const { bridge, sourceId } = input;
  if (!bridge) {
    return () => {};
  }

  bridge.replaceVisibleAgentIds(sourceId, input.active && input.verified ? [input.agentId] : []);
  return () => bridge.replaceVisibleAgentIds(sourceId, []);
}
