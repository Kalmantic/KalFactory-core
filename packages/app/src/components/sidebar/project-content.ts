import type { SidebarProjectEntry } from "@/hooks/sidebar-workspaces-view-model";
import type { Agent } from "@/stores/session-store";
import { FACTORY_OWNED_LABEL } from "@/utils/factory-owned-agent";
import type { FactorySidebarRow } from "@/utils/factory-sidebar-summary";
import { normalizeWorkspaceOpaqueId } from "@/utils/workspace-identity";

export interface ProjectSidebarContent {
  project: SidebarProjectEntry;
  chats: Agent[];
  squads: FactorySidebarRow[];
}

const workspaceKey = (serverId: string, workspaceId: string) =>
  JSON.stringify([serverId, normalizeWorkspaceOpaqueId(workspaceId)]);
const agentKey = (agent: Agent) => JSON.stringify([agent.serverId, agent.id]);
const squadKey = (squad: FactorySidebarRow) =>
  JSON.stringify([squad.serverId, squad.cwd.replace(/[\\/]+$/, ""), squad.factoryId]);

/** Join only by host and durable workspace identity; unresolved inventory remains unlinked. */
export function projectSidebarContent(input: {
  projects: readonly SidebarProjectEntry[];
  agents: readonly Agent[];
  squads: readonly FactorySidebarRow[];
}): {
  projects: ProjectSidebarContent[];
  unlinkedChats: Agent[];
  unlinkedSquads: FactorySidebarRow[];
} {
  const projects = input.projects.map(
    (project) => ({ project, chats: [], squads: [] }) as ProjectSidebarContent,
  );
  const byWorkspace = new Map<string, ProjectSidebarContent | null>();
  for (const content of projects) {
    for (const workspace of content.project.workspaces) {
      const key = workspaceKey(workspace.serverId, workspace.workspaceId);
      const previous = byWorkspace.get(key);
      byWorkspace.set(key, previous === undefined || previous === content ? content : null);
    }
  }
  const seenAgents = new Set<string>();
  const unlinkedChats: Agent[] = [];
  for (const agent of input.agents) {
    const identity = agentKey(agent);
    if (seenAgents.has(identity)) continue;
    seenAgents.add(identity);
    if (agent.archivedAt || agent.parentAgentId || agent.labels[FACTORY_OWNED_LABEL]?.trim())
      continue;
    const content =
      agent.workspaceId && byWorkspace.get(workspaceKey(agent.serverId, agent.workspaceId));
    if (content) content.chats.push(agent);
    else unlinkedChats.push(agent);
  }
  const seenSquads = new Set<string>();
  const unlinkedSquads: FactorySidebarRow[] = [];
  for (const squad of input.squads) {
    const identity = squadKey(squad);
    if (seenSquads.has(identity)) continue;
    seenSquads.add(identity);
    const content =
      squad.workspaceId && byWorkspace.get(workspaceKey(squad.serverId, squad.workspaceId));
    if (content) content.squads.push(squad);
    else unlinkedSquads.push(squad);
  }
  return { projects, unlinkedChats, unlinkedSquads };
}

/** A workspace a Factory run lives in shows as its Squad row, so it is not listed again. */
export function workspacesWithoutSquads<T extends { serverId: string; workspaceId: string }>(
  workspaces: readonly T[],
  squads: readonly FactorySidebarRow[],
): T[] {
  const squadWorkspaces = new Set(
    squads.flatMap((squad) =>
      squad.workspaceId ? [workspaceKey(squad.serverId, squad.workspaceId)] : [],
    ),
  );
  return workspaces.filter(
    (workspace) => !squadWorkspaces.has(workspaceKey(workspace.serverId, workspace.workspaceId)),
  );
}

const SINGLE_MESSAGE_WINDOW_MS = 10_000;
const QUIET_BEFORE_ARCHIVE_MS = 60 * 60_000;

/**
 * Chats that only ever got one message: the user's only message arrived as the chat was made
 * (the host moves `lastUserMessageAt` on every message). They are archived once they have been
 * quiet for an hour, so a reply is never pulled away while it is being read.
 */
export function oneMessageChats(chats: readonly Agent[], now: number): Agent[] {
  return chats.filter((agent) => {
    if (agent.archivedAt || agent.activeTurn || agent.pendingPermissions.length > 0) return false;
    if (agent.status === "running" || agent.status === "initializing") return false;
    if (!agent.lastUserMessageAt) return false;
    const single =
      agent.lastUserMessageAt.getTime() - agent.createdAt.getTime() <= SINGLE_MESSAGE_WINDOW_MS;
    return single && now - agent.lastActivityAt.getTime() >= QUIET_BEFORE_ARCHIVE_MS;
  });
}
