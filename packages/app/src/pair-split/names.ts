import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { coworkerTabName, workspaceTabAgentId } from "./tab-agent";
import { resolveAgentTabLabel } from "@/panels/agent-tab-identity";
import { useSessionStore } from "@/stores/session-store";

/** An agent's name as its tab shows it; null while the host has not listed the agent. */
export function agentDisplayName(serverId: string, agentId: string): string | null {
  const agent = useSessionStore.getState().sessions[serverId]?.agents.get(agentId);
  const key = agent?.workspaceId
    ? buildWorkspaceTabPersistenceKey({ serverId, workspaceId: agent.workspaceId })
    : null;
  const tab = key
    ? useWorkspaceLayoutStore
        .getState()
        .getWorkspaceTabs(key)
        .find((candidate) => workspaceTabAgentId(candidate.target) === agentId)
    : null;
  return (
    (tab ? coworkerTabName(tab.target) : null) ??
    (agent ? resolveAgentTabLabel(agent.title ?? null, agent.cwd ?? null) : null)
  );
}

export function useAgentDisplayName(serverId: string, agentId: string | null): string | null {
  const agent = useSessionStore((state) =>
    agentId ? state.sessions[serverId]?.agents.get(agentId) : undefined,
  );
  const key = agent?.workspaceId
    ? buildWorkspaceTabPersistenceKey({ serverId, workspaceId: agent.workspaceId })
    : null;
  const layout = useWorkspaceLayoutStore((state) =>
    key ? state.layoutByWorkspace[key] : undefined,
  );
  const tab =
    layout && key
      ? useWorkspaceLayoutStore
          .getState()
          .getWorkspaceTabs(key)
          .find((candidate) => workspaceTabAgentId(candidate.target) === agentId)
      : null;
  return (
    (tab ? coworkerTabName(tab.target) : null) ??
    (agent ? resolveAgentTabLabel(agent.title ?? null, agent.cwd ?? null) : null)
  );
}
