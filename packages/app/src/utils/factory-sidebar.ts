import type {
  SidebarProjectEntry,
  SidebarWorkspaceEntry,
} from "@/hooks/sidebar-workspaces-view-model";
import {
  FACTORY_OWNED_LABEL,
  FACTORY_ROLE_LABEL,
  factoryDirectoryKey,
  isFactoryOwnedAgent,
  isFactorySlugName,
  isFactoryWorkspacePath,
  workspaceDirectoryKey,
} from "@/utils/factory-owned-agent";
import { normalizeWorkspaceOpaqueId } from "@/utils/workspace-identity";

export const FACTORY_APP_NAME = "open-Factory";

export interface FactoryNameFields {
  title?: string | null;
  name: string;
  currentBranch?: string | null;
  gitRuntime?: { currentBranch?: string | null } | null;
  workspaceDirectory?: string | null;
}

function factoryNameFields(input: FactoryNameFields): {
  title: string | null;
  name: string;
  currentBranch: string | null;
  workspaceDirectory: string | null;
} {
  return {
    title: input.title ?? null,
    name: input.name,
    currentBranch: input.currentBranch ?? input.gitRuntime?.currentBranch ?? null,
    workspaceDirectory: input.workspaceDirectory ?? null,
  };
}

function isGitBranchAlias(value: string, currentBranch: string | null): boolean {
  // Branch-derived names are not Factory names. See docs/factory-floor.md.
  const trimmed = value.trim();
  const lower = trimmed.toLowerCase();
  if (lower === "main" || lower === "master") {
    return true;
  }
  const branch = currentBranch?.trim();
  return Boolean(branch) && trimmed === branch;
}

export function factoryWorkspaceDisplayName(input: FactoryNameFields): string | null {
  const fields = factoryNameFields(input);
  const title = fields.title?.trim();
  if (title && !isFactorySlugName(title)) {
    return title;
  }
  const name = fields.name.trim();
  if (name && !isFactorySlugName(name) && !isGitBranchAlias(name, fields.currentBranch)) {
    return name;
  }
  return null;
}

export function inheritFactoryWorkspaceName(
  input: FactoryNameFields,
  siblings: readonly FactoryNameFields[],
): string | null {
  const own = factoryWorkspaceDisplayName(input);
  if (own) {
    return own;
  }
  const directoryKey = workspaceDirectoryKey(factoryNameFields(input).workspaceDirectory);
  if (!directoryKey) {
    return null;
  }
  for (const sibling of siblings) {
    if (workspaceDirectoryKey(factoryNameFields(sibling).workspaceDirectory) !== directoryKey) {
      continue;
    }
    const named = factoryWorkspaceDisplayName(sibling);
    if (named) {
      return named;
    }
  }
  return null;
}

export function resolveFactoryWorkspaceLabel(
  input: FactoryNameFields,
  siblings: readonly FactoryNameFields[] = [],
  productName = FACTORY_APP_NAME,
): string {
  return inheritFactoryWorkspaceName(input, siblings) ?? productName;
}

export const FACTORY_WATCH_SIDEBAR_ROLES = ["governor", "design", "architecture"] as const;

export type FactoryWatchSidebarRole = (typeof FACTORY_WATCH_SIDEBAR_ROLES)[number];

export const FACTORY_SIDEBAR_STAGES = [{ id: "floor", label: "Agent Squad" }] as const;

export interface FactoryWatchStation {
  agentId: string | null;
  workspaceId: string;
  role: FactoryWatchSidebarRole;
  label: string;
  doing: string;
  block: string | null;
}

/**
 * Host-composer recipients are deliberately separate from the three-row
 * sidebar projection. A Factory plan may materialize any station role.
 */
export interface FactoryFloorRecipient {
  agentId: string;
  factoryId: string;
  role: string;
  status: "working" | "idle";
}

export interface FactoryPinnedAgent {
  agentId: string;
  label: string;
  doing: string;
}

export interface FactorySidebarPresentation {
  projects: SidebarProjectEntry[];
  workspaceEntriesByKey: Map<string, SidebarWorkspaceEntry>;
  projectNamesByViewKey: Map<string, string>;
}

const WATCH_ROLE_LABEL: Record<FactoryWatchSidebarRole, string> = {
  governor: "PM Maya",
  design: "Designer Leah",
  architecture: "CTO Owen",
};

function isFactoryWatchSidebarRole(
  role: string | null | undefined,
): role is FactoryWatchSidebarRole {
  return role === "governor" || role === "design" || role === "architecture";
}

export function factorySidebarStationLabel(role: string): string {
  if (role === "governor" || role === "design" || role === "architecture") {
    return WATCH_ROLE_LABEL[role];
  }
  return role;
}

export function factoryStationDoing(status: string): string {
  if (status === "running" || status === "initializing") {
    return "working";
  }
  if (status === "error") {
    return "error";
  }
  return "waiting";
}

export function collectFactoryAgentWorkspaceIds(
  agents: Iterable<{
    workspaceId?: string | null;
    labels?: Readonly<Record<string, string>> | null;
    cwd?: string | null;
  }>,
): Set<string> {
  const ids = new Set<string>();
  for (const agent of agents) {
    if (!isFactoryOwnedAgent(agent)) {
      continue;
    }
    const workspaceId = normalizeWorkspaceOpaqueId(agent.workspaceId);
    if (workspaceId) {
      ids.add(workspaceId);
    }
  }
  return ids;
}

export function factoryAgentWorkspaceIdsEqual(left: Set<string>, right: Set<string>): boolean {
  if (left.size !== right.size) {
    return false;
  }
  for (const id of left) {
    if (!right.has(id)) {
      return false;
    }
  }
  return true;
}

export function listFactoryPinnedAgents(input: {
  agents: Iterable<{
    id: string;
    title?: string | null;
    status: string;
    workspaceId?: string | null;
    labels?: Readonly<Record<string, string>> | null;
    cwd?: string | null;
  }>;
  pinnedAgentIds: ReadonlySet<string>;
  workspaceId: string;
  workspaceDirectory?: string | null;
}): FactoryPinnedAgent[] {
  if (input.pinnedAgentIds.size === 0) {
    return [];
  }
  const directoryKey = factoryDirectoryKey(input.workspaceDirectory);
  const normalizedWorkspaceId = normalizeWorkspaceOpaqueId(input.workspaceId);
  const byId = new Map<string, FactoryPinnedAgent>();
  for (const agent of input.agents) {
    if (!input.pinnedAgentIds.has(agent.id)) {
      continue;
    }
    const sameWorkspace =
      Boolean(normalizedWorkspaceId) &&
      normalizeWorkspaceOpaqueId(agent.workspaceId) === normalizedWorkspaceId;
    const sameCwd = directoryKey !== null && factoryDirectoryKey(agent.cwd) === directoryKey;
    if (!sameWorkspace && !sameCwd) {
      continue;
    }
    byId.set(agent.id, {
      agentId: agent.id,
      label: pinnedAgentLabel(agent),
      doing: factoryStationDoing(agent.status),
    });
  }
  const listed: FactoryPinnedAgent[] = [];
  for (const agentId of input.pinnedAgentIds) {
    const agent = byId.get(agentId);
    if (agent) {
      listed.push(agent);
    }
  }
  return listed;
}

function pinnedAgentLabel(agent: {
  title?: string | null;
  labels?: Readonly<Record<string, string>> | null;
}): string {
  const title = agent.title?.trim();
  if (title) {
    return title;
  }
  const role = agent.labels?.[FACTORY_ROLE_LABEL]?.trim();
  if (role) {
    return factorySidebarStationLabel(role);
  }
  return "Agent";
}

export function isLiveFactoryStatus(status: string | null | undefined): boolean {
  return (
    status === "forming" ||
    status === "running" ||
    status === "needs_attention" ||
    status === "waiting_for_provider"
  );
}

export function parseFactorySnapshotStatus(output: unknown): string | null {
  if (!output || typeof output !== "object") {
    return null;
  }
  if (!("ok" in output) || output.ok !== true) {
    return null;
  }
  if (!("snapshot" in output) || output.snapshot == null || typeof output.snapshot !== "object") {
    return null;
  }
  if (!("status" in output.snapshot) || typeof output.snapshot.status !== "string") {
    return null;
  }
  return output.snapshot.status;
}

export function pickFactoryFloorSteerAgent(
  stations: readonly FactoryWatchStation[],
): string | null {
  // Floor does not pick Claude vs Codex. The working station's provider fills composer chrome.
  const working = stations.find((station) => station.agentId && station.doing === "working");
  if (working?.agentId) {
    return working.agentId;
  }
  const named = stations.find((station) => station.agentId);
  return named?.agentId ?? null;
}

export function listFactoryFloorRecipients(input: {
  agents: Iterable<{
    id: string;
    workspaceId?: string | null;
    status: string;
    labels?: Readonly<Record<string, string>> | null;
  }>;
  workspaceId: string;
}): FactoryFloorRecipient[] {
  const workspaceId = normalizeWorkspaceOpaqueId(input.workspaceId);
  if (!workspaceId) return [];
  const recipients: FactoryFloorRecipient[] = [];
  for (const agent of input.agents) {
    if (normalizeWorkspaceOpaqueId(agent.workspaceId) !== workspaceId) continue;
    const factoryId = agent.labels?.[FACTORY_OWNED_LABEL]?.trim();
    const role = agent.labels?.[FACTORY_ROLE_LABEL]?.trim();
    const status = factoryFloorRecipientStatus(agent.status);
    if (!factoryId || !role || !status) continue;
    recipients.push({ agentId: agent.id, factoryId, role, status });
  }
  return recipients;
}

/**
 * Never select a stale Factory by directory. When two all-idle Factory runs
 * share a workspace, the Floor stays unavailable until a live fact separates
 * them instead of steering the wrong archived run.
 */
export function pickFactoryFloorRecipient(
  recipients: readonly FactoryFloorRecipient[],
): string | null {
  const byFactory = new Map<string, FactoryFloorRecipient[]>();
  for (const recipient of recipients) {
    const group = byFactory.get(recipient.factoryId);
    if (group) group.push(recipient);
    else byFactory.set(recipient.factoryId, [recipient]);
  }
  const ranked = [...byFactory.values()]
    .map((group) => ({
      group,
      rank: Math.min(...group.map((recipient) => recipientRank(recipient))),
    }))
    .sort((left, right) => left.rank - right.rank);
  const first = ranked[0];
  if (!first || ranked.filter((candidate) => candidate.rank === first.rank).length !== 1)
    return null;
  return (
    [...first.group].sort((left, right) => {
      const rank = recipientRank(left) - recipientRank(right);
      return rank !== 0 ? rank : left.agentId.localeCompare(right.agentId);
    })[0]?.agentId ?? null
  );
}

function factoryFloorRecipientStatus(status: string): FactoryFloorRecipient["status"] | null {
  if (status === "running" || status === "initializing") return "working";
  if (status === "idle") return "idle";
  return null;
}

function recipientRank(recipient: FactoryFloorRecipient): number {
  return recipient.status === "working" ? 0 : 1;
}

export function shouldBindFactoryFloorComposer(input: { agentId: string | null }): boolean {
  return input.agentId !== null;
}

export function resolveFactoryFloorComposerKind(input: {
  agentId: string | null;
  startSlotBound: boolean;
}): { kind: "bound"; agentId: string } | { kind: "start" } {
  if (input.agentId !== null && !input.startSlotBound) {
    return { kind: "bound", agentId: input.agentId };
  }
  return { kind: "start" };
}

export function listFactoryWatchStations(input: {
  agents: Iterable<{
    id: string;
    workspaceId?: string | null;
    status: string;
    labels?: Readonly<Record<string, string>> | null;
    cwd?: string | null;
  }>;
  workspaceId: string;
  workspaceDirectory?: string | null;
}): FactoryWatchStation[] {
  const directoryKey = factoryDirectoryKey(input.workspaceDirectory);
  const normalizedWorkspaceId = normalizeWorkspaceOpaqueId(input.workspaceId);
  const byRole = new Map<FactoryWatchSidebarRole, FactoryWatchStation>();
  for (const agent of input.agents) {
    if (agent.status === "closed") continue;
    const sameWorkspace =
      Boolean(normalizedWorkspaceId) &&
      normalizeWorkspaceOpaqueId(agent.workspaceId) === normalizedWorkspaceId;
    const sameCwd = directoryKey !== null && factoryDirectoryKey(agent.cwd) === directoryKey;
    if (!sameWorkspace && !sameCwd) {
      continue;
    }
    if (!isFactoryOwnedAgent(agent)) {
      continue;
    }
    const role = agent.labels?.[FACTORY_ROLE_LABEL]?.trim();
    if (!isFactoryWatchSidebarRole(role)) {
      continue;
    }
    if (byRole.has(role)) {
      continue;
    }
    const workspaceId = normalizeWorkspaceOpaqueId(agent.workspaceId) ?? normalizedWorkspaceId;
    if (!workspaceId) {
      continue;
    }
    byRole.set(role, {
      agentId: agent.id,
      workspaceId,
      role,
      label: factorySidebarStationLabel(role),
      doing: factoryStationDoing(agent.status),
      block: null,
    });
  }
  return FACTORY_WATCH_SIDEBAR_ROLES.map((role) => {
    const station = byRole.get(role);
    if (station) {
      return station;
    }
    return {
      agentId: null,
      workspaceId: normalizedWorkspaceId ?? input.workspaceId,
      role,
      label: factorySidebarStationLabel(role),
      doing: "waiting",
      block: null,
    };
  });
}

export function isFactorySidebarProject(project: {
  workspaces: readonly { workspaceDirectory?: string | null }[];
}): boolean {
  if (project.workspaces.length !== 1) {
    return false;
  }
  return isFactoryWorkspacePath(project.workspaces[0]?.workspaceDirectory);
}

export function presentFactorySidebarProjects(input: {
  projects: readonly SidebarProjectEntry[];
  workspaceEntriesByKey: ReadonlyMap<string, SidebarWorkspaceEntry>;
  projectNamesByViewKey: ReadonlyMap<string, string>;
  selectedWorkspaceKey?: string | null;
  pinnedWorkspaceKeys?: ReadonlySet<string>;
  factoryAgentWorkspaceIds?: ReadonlySet<string>;
  productName?: string;
}): FactorySidebarPresentation {
  const hiddenKeys = factoryCloneKeysToHide({
    entries: input.workspaceEntriesByKey,
    selectedWorkspaceKey: input.selectedWorkspaceKey ?? null,
    pinnedWorkspaceKeys: input.pinnedWorkspaceKeys ?? EMPTY_KEYS,
    factoryAgentWorkspaceIds: input.factoryAgentWorkspaceIds ?? EMPTY_KEYS,
  });
  const visibleEntries = new Map<string, SidebarWorkspaceEntry>();
  for (const [workspaceKey, entry] of input.workspaceEntriesByKey) {
    if (!hiddenKeys.has(workspaceKey)) {
      visibleEntries.set(workspaceKey, entry);
    }
  }
  const workspaceEntriesByKey = inheritFactoryTitles(visibleEntries, input.workspaceEntriesByKey);
  const projects: SidebarProjectEntry[] = [];
  const projectNamesByViewKey = new Map(input.projectNamesByViewKey);
  for (const project of input.projects) {
    if (project.workspaces.length === 0) {
      projects.push(project);
      projectNamesByViewKey.set(project.viewKey, project.projectName);
      continue;
    }
    let workspaces = project.workspaces;
    if (hiddenKeys.size > 0) {
      const visible = project.workspaces.filter(
        (workspace) => !hiddenKeys.has(workspace.workspaceKey),
      );
      if (visible.length !== project.workspaces.length) {
        workspaces = visible;
      }
    }
    if (workspaces.length === 0) {
      continue;
    }
    const projectName = factoryProjectDisplayName(
      project.projectName,
      workspaces,
      workspaceEntriesByKey,
      input.productName ?? FACTORY_APP_NAME,
      input.selectedWorkspaceKey ?? null,
      input.pinnedWorkspaceKeys ?? EMPTY_KEYS,
    );
    if (workspaces === project.workspaces && projectName === project.projectName) {
      projects.push(project);
    } else {
      projects.push({
        ...project,
        projectName,
        workspaces,
        ...(workspaces !== project.workspaces && {
          statusWorkspaces: project.statusWorkspaces ?? project.workspaces,
        }),
      });
    }
    projectNamesByViewKey.set(project.viewKey, projectName);
  }
  return { projects, workspaceEntriesByKey, projectNamesByViewKey };
}

const EMPTY_KEYS: ReadonlySet<string> = new Set();

function factoryCloneKeysToHide(input: {
  entries: ReadonlyMap<string, SidebarWorkspaceEntry>;
  selectedWorkspaceKey: string | null;
  pinnedWorkspaceKeys: ReadonlySet<string>;
  factoryAgentWorkspaceIds: ReadonlySet<string>;
}): Set<string> {
  const groups = new Map<string, SidebarWorkspaceEntry[]>();
  for (const entry of input.entries.values()) {
    const directoryKey = workspaceDirectoryKey(entry.workspaceDirectory);
    if (!directoryKey) {
      continue;
    }
    const groupKey = `${entry.serverId}\0${directoryKey}`;
    const group = groups.get(groupKey);
    if (group) {
      group.push(entry);
    } else {
      groups.set(groupKey, [entry]);
    }
  }
  const hidden = new Set<string>();
  for (const group of groups.values()) {
    if (group.length < 2) {
      continue;
    }
    const winner = group[0];
    if (!winner) {
      continue;
    }
    const winnerKey = pickFactoryCloneWinner(group, input, winner).workspaceKey;
    for (const entry of group) {
      if (entry.workspaceKey !== winnerKey && !input.pinnedWorkspaceKeys.has(entry.workspaceKey)) {
        hidden.add(entry.workspaceKey);
      }
    }
  }
  return hidden;
}

function pickFactoryCloneWinner(
  group: SidebarWorkspaceEntry[],
  input: {
    selectedWorkspaceKey: string | null;
    pinnedWorkspaceKeys: ReadonlySet<string>;
    factoryAgentWorkspaceIds: ReadonlySet<string>;
  },
  initial: SidebarWorkspaceEntry,
): SidebarWorkspaceEntry {
  let winner = initial;
  for (const entry of group) {
    if (compareFactoryCloneRank(entry, winner, input) < 0) {
      winner = entry;
    }
  }
  return winner;
}

function compareFactoryCloneRank(
  left: SidebarWorkspaceEntry,
  right: SidebarWorkspaceEntry,
  input: {
    selectedWorkspaceKey: string | null;
    pinnedWorkspaceKeys: ReadonlySet<string>;
    factoryAgentWorkspaceIds: ReadonlySet<string>;
  },
): number {
  const selected =
    rankFlag(left.workspaceKey === input.selectedWorkspaceKey) -
    rankFlag(right.workspaceKey === input.selectedWorkspaceKey);
  if (selected !== 0) {
    return selected;
  }
  const pinned =
    rankFlag(input.pinnedWorkspaceKeys.has(left.workspaceKey)) -
    rankFlag(input.pinnedWorkspaceKeys.has(right.workspaceKey));
  if (pinned !== 0) {
    return pinned;
  }
  const ownsAgents =
    rankFlag(input.factoryAgentWorkspaceIds.has(left.workspaceId)) -
    rankFlag(input.factoryAgentWorkspaceIds.has(right.workspaceId));
  if (ownsAgents !== 0) {
    return ownsAgents;
  }
  const titled = rankFlag(hasFactoryDisplayName(left)) - rankFlag(hasFactoryDisplayName(right));
  if (titled !== 0) {
    return titled;
  }
  return left.workspaceKey.localeCompare(right.workspaceKey);
}

export interface FactorySeatFact {
  role: string;
  doing: string;
  agentId: string | null;
  block: string | null;
}

export function applyFactorySeatFacts(
  stations: FactoryWatchStation[],
  seats: readonly FactorySeatFact[],
): FactoryWatchStation[] {
  const byRole = new Map(seats.map((seat) => [seat.role, seat]));
  return stations.map((station) => {
    const seat = byRole.get(station.role);
    if (!seat) {
      return station;
    }
    return {
      ...station,
      doing: seat.doing,
      agentId: seat.agentId ?? station.agentId,
      block: seat.block,
    };
  });
}

export function parseFactorySeats(output: unknown): FactorySeatFact[] | null {
  const seats = factorySeatList(output);
  if (!seats) {
    return null;
  }
  const parsed: FactorySeatFact[] = [];
  for (const item of seats) {
    const seat = parseFactorySeat(item);
    if (!seat) {
      return null;
    }
    parsed.push(seat);
  }
  return parsed;
}

function factorySeatList(output: unknown): unknown[] | null {
  if (!output || typeof output !== "object") {
    return null;
  }
  if (!("ok" in output) || output.ok !== true) {
    return null;
  }
  if (!("seats" in output) || !Array.isArray(output.seats)) {
    return null;
  }
  return output.seats;
}

function parseFactorySeat(item: unknown): FactorySeatFact | null {
  if (!item || typeof item !== "object") {
    return null;
  }
  if (!("role" in item) || typeof item.role !== "string") {
    return null;
  }
  if (!("doing" in item) || typeof item.doing !== "string") {
    return null;
  }
  const agentId = "agentId" in item ? item.agentId : null;
  const block = "block" in item ? item.block : null;
  if (agentId !== null && typeof agentId !== "string") {
    return null;
  }
  if (block !== null && typeof block !== "string") {
    return null;
  }
  return {
    role: item.role,
    doing: item.doing,
    agentId: typeof agentId === "string" ? agentId : null,
    block: typeof block === "string" ? block : null,
  };
}

function rankFlag(value: boolean): number {
  return value ? 0 : 1;
}

function hasFactoryDisplayName(entry: SidebarWorkspaceEntry): boolean {
  return factoryWorkspaceDisplayName(entry) !== null;
}

function inheritFactoryTitles(
  visible: Map<string, SidebarWorkspaceEntry>,
  all: ReadonlyMap<string, SidebarWorkspaceEntry>,
): Map<string, SidebarWorkspaceEntry> {
  const siblings = [...all.values()];
  let changed = false;
  const next = new Map<string, SidebarWorkspaceEntry>();
  for (const [key, entry] of visible) {
    const inherited = inheritFactoryWorkspaceName(entry, siblings);
    if (inherited && factoryWorkspaceDisplayName(entry) !== inherited) {
      changed = true;
      next.set(key, { ...entry, title: inherited });
    } else {
      next.set(key, entry);
    }
  }
  return changed ? next : visible;
}

function factoryProjectDisplayName(
  projectName: string,
  workspaces: readonly { workspaceKey: string }[],
  entries: ReadonlyMap<string, SidebarWorkspaceEntry>,
  productName: string,
  selectedWorkspaceKey: string | null,
  pinnedWorkspaceKeys: ReadonlySet<string>,
): string {
  const bareBranch = isGitBranchAlias(projectName, null);
  if (!bareBranch && !isFactorySlugName(projectName) && !isFactoryWorkspacePath(projectName)) {
    return projectName;
  }
  const selectedEntry = selectedWorkspaceKey ? entries.get(selectedWorkspaceKey) : undefined;
  const selectedDirectory = workspaceDirectoryKey(selectedEntry?.workspaceDirectory);
  if (
    selectedEntry &&
    selectedDirectory &&
    workspaces.some((workspace) => workspace.workspaceKey === selectedWorkspaceKey) &&
    workspaces.some(
      (workspace) =>
        workspace.workspaceKey !== selectedWorkspaceKey &&
        pinnedWorkspaceKeys.has(workspace.workspaceKey) &&
        workspaceDirectoryKey(entries.get(workspace.workspaceKey)?.workspaceDirectory) ===
          selectedDirectory,
    )
  ) {
    const selectedName = factoryWorkspaceDisplayName(selectedEntry);
    if (selectedName) return selectedName;
  }
  for (const workspace of workspaces) {
    const entry = entries.get(workspace.workspaceKey);
    if (!entry) {
      continue;
    }
    const named = factoryWorkspaceDisplayName(entry);
    if (named) {
      return named;
    }
  }
  return bareBranch ? productName : projectName;
}
