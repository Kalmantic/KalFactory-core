import { normalizeWorkspaceOpaqueId } from "@/utils/workspace-identity";

export const FACTORY_OWNED_LABEL = "openkals.factory.id";
export const FACTORY_INTAKE_LABEL = "openkals.factory.intake-id";
export const COWORKER_RUN_LABEL = "openkals.coworker.run-id";
export const COWORKER_WORKSPACE_PANEL_ID = "ai-coworker";
export const FACTORY_ROLE_LABEL = "openkals.factory.role";
export const FACTORY_WORKSPACE_PANEL_ID = "factory-floor";
export const FACTORY_INTAKE_WORKSPACE_PANEL_ID = "factory-planning";

const FACTORY_WORKSPACE_DIR_RE = /^factory-\d{8}-\d{4}-[a-z0-9]+$/;

export interface FactoryOwnedAgentLike {
  workspaceId?: string | null;
  labels?: Readonly<Record<string, string>> | null;
  cwd?: string | null;
}

function trimDirectory(path: string | null | undefined): string | null {
  if (!path) {
    return null;
  }
  const trimmed = path.replace(/[\\/]+$/, "");
  return trimmed.length > 0 ? trimmed : null;
}

export function factoryWorkspaceBasename(directory: string | null | undefined): string | null {
  const trimmed = trimDirectory(directory);
  if (!trimmed) {
    return null;
  }
  const slash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
}

export function isFactoryWorkspacePath(directory: string | null | undefined): boolean {
  const base = factoryWorkspaceBasename(directory);
  return base !== null && FACTORY_WORKSPACE_DIR_RE.test(base);
}

/**
 * A folder Factory made for its own use, not one the user works in: anything
 * under a `Factories` root (PR review worktrees, run folders), a
 * `factory-YYYYMMDD-HHMM-…` run folder, or a throwaway named with a millisecond
 * timestamp. A new chat never opens in one by default.
 */
export function isFactoryInternalPath(directory: string | null | undefined): boolean {
  if (!directory) return false;
  const normalized = directory.replace(/\\/g, "/").replace(/\/+$/, "");
  if (/(^|\/)Factories\//.test(normalized)) return true;
  if (isFactoryWorkspacePath(normalized)) return true;
  const base = normalized.slice(normalized.lastIndexOf("/") + 1);
  return /-\d{13}$/.test(base);
}

export function factoryDirectoryKey(directory: string | null | undefined): string | null {
  if (!isFactoryWorkspacePath(directory)) {
    return null;
  }
  return trimDirectory(directory);
}

/** Any workspace directory key for clone collapse / title inherit (not only factory-* paths). */
export function workspaceDirectoryKey(directory: string | null | undefined): string | null {
  return trimDirectory(directory);
}

export function isFactorySlugName(name: string | null | undefined): boolean {
  if (!name) {
    return false;
  }
  return FACTORY_WORKSPACE_DIR_RE.test(name.trim());
}

export function isFactoryOwnedAgent(agent: FactoryOwnedAgentLike | null | undefined): boolean {
  for (const label of [FACTORY_OWNED_LABEL, FACTORY_INTAKE_LABEL, COWORKER_RUN_LABEL]) {
    const value = agent?.labels?.[label];
    if (typeof value === "string" && value.trim().length > 0) {
      return true;
    }
  }
  return isFactoryWorkspacePath(agent?.cwd);
}

/**
 * Intake planners are Factory-owned for tab lifecycle, but they are not a
 * running Factory. Keep this distinct from ownership so opening a planning
 * conversation cannot cause Floor to replace the explicitly selected panel.
 */
export function isFactoryExecutionAgent(agent: FactoryOwnedAgentLike | null | undefined): boolean {
  const factoryId = agent?.labels?.[FACTORY_OWNED_LABEL];
  if (typeof factoryId === "string" && factoryId.trim().length > 0) {
    return true;
  }
  if (agent?.labels?.[COWORKER_RUN_LABEL]?.trim()) return false;
  const intakeId = agent?.labels?.[FACTORY_INTAKE_LABEL];
  if (typeof intakeId === "string" && intakeId.trim().length > 0) {
    return false;
  }
  return isFactoryWorkspacePath(agent?.cwd);
}

export function isFactoryWorkspaceHome(input: {
  agents: Iterable<FactoryOwnedAgentLike>;
  workspaceId?: string | null;
  workspaceDirectory?: string | null;
}): boolean {
  return factoryWorkspaceHomeKind(input) === "execution";
}

/**
 * Picks the durable Factory landing surface for a workspace. Intake planners
 * are owned by Factory but do not imply a running Floor; an execution station
 * always takes precedence once approval starts the Factory.
 */
export function factoryWorkspaceHomeKind(input: {
  agents: Iterable<FactoryOwnedAgentLike>;
  workspaceId?: string | null;
  workspaceDirectory?: string | null;
}): "execution" | "intake" | "coworker" | null {
  const workspaceId = normalizeWorkspaceOpaqueId(input.workspaceId);
  let hasIntakePlanner = false;
  let hasCoworker = false;
  for (const agent of input.agents) {
    if (workspaceId && normalizeWorkspaceOpaqueId(agent.workspaceId) !== workspaceId) {
      continue;
    }
    if (isFactoryExecutionAgent(agent)) {
      return "execution";
    }
    hasCoworker ||= Boolean(agent.labels?.[COWORKER_RUN_LABEL]?.trim());
    const intakeId = agent.labels?.[FACTORY_INTAKE_LABEL];
    hasIntakePlanner ||= typeof intakeId === "string" && intakeId.trim().length > 0;
  }
  if (hasIntakePlanner) {
    return "intake";
  }
  if (hasCoworker) return "coworker";
  // A legacy Factory directory still opens Floor before an intake exists.
  return isFactoryWorkspacePath(input.workspaceDirectory) ? "execution" : null;
}

export function factoryIdForWorkspace(input: {
  agents: Iterable<{
    workspaceId?: string | null;
    labels?: Readonly<Record<string, string>> | null;
    cwd?: string | null;
  }>;
  workspaceId: string;
  workspaceDirectory?: string | null;
}): string | null {
  const normalizedWorkspaceId = normalizeWorkspaceOpaqueId(input.workspaceId);
  const directoryKey = factoryDirectoryKey(input.workspaceDirectory);
  for (const agent of input.agents) {
    const sameWorkspace =
      Boolean(normalizedWorkspaceId) &&
      normalizeWorkspaceOpaqueId(agent.workspaceId) === normalizedWorkspaceId;
    const sameCwd = directoryKey !== null && factoryDirectoryKey(agent.cwd) === directoryKey;
    if (!sameWorkspace && !sameCwd) {
      continue;
    }
    const id = agent.labels?.[FACTORY_OWNED_LABEL]?.trim();
    if (id) {
      return id;
    }
  }
  return null;
}

export function collectFactoryOwnedAgentIds(
  agents: Iterable<{
    id: string;
    workspaceId?: string | null;
    labels?: Readonly<Record<string, string>> | null;
    cwd?: string | null;
  }>,
  workspaceId: string,
  workspaceDirectory?: string | null,
): Set<string> {
  const ids = new Set<string>();
  const normalizedWorkspaceId = normalizeWorkspaceOpaqueId(workspaceId);
  const directoryKey = trimDirectory(workspaceDirectory);
  const collectByCwd = Boolean(directoryKey && isFactoryWorkspacePath(directoryKey));
  if (!normalizedWorkspaceId && !collectByCwd) {
    return ids;
  }
  for (const agent of agents) {
    const sameWorkspace =
      Boolean(normalizedWorkspaceId) &&
      normalizeWorkspaceOpaqueId(agent.workspaceId) === normalizedWorkspaceId;
    const sameCwd =
      collectByCwd && directoryKey !== null && trimDirectory(agent.cwd) === directoryKey;
    if (!sameWorkspace && !sameCwd) {
      continue;
    }
    if (isFactoryOwnedAgent(agent)) {
      ids.add(agent.id);
    }
  }
  return ids;
}
