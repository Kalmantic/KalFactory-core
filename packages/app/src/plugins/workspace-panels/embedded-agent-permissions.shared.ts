import { agentConversationBelongsToWorkspace } from "./embedded-agent-conversation.shared";

interface PermissionAgent {
  id: string;
  workspaceId?: string | null;
  status: string;
  archivedAt?: string | null;
  labels?: Readonly<Record<string, string>>;
}

export function agentPermissionTargetMatches(input: {
  agent: PermissionAgent | null;
  agentId: string;
  workspaceId: string;
  expectedLabels?: Readonly<Record<string, string>>;
}): boolean {
  const { agent } = input;
  return (
    agent !== null &&
    agent.id === input.agentId &&
    !agent.archivedAt &&
    agent.status !== "closed" &&
    agent.status !== "error" &&
    agentConversationBelongsToWorkspace({
      agentWorkspaceId: agent.workspaceId,
      panelWorkspaceId: input.workspaceId,
    }) &&
    Object.entries(input.expectedLabels ?? {}).every(
      ([key, value]) => agent.labels?.[key] === value,
    )
  );
}
