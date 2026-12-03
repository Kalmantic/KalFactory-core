// Pair split: two agents of one workspace locked side by side, each able to send the other its
// messages. A pair is app state only; the daemon sees ordinary agent messages.

/** How many pair colours the theme defines; also the most pairs a workspace can hold. */
export const PAIR_COLOR_COUNT = 5;
export const MIN_PAIRS_PER_WORKSPACE = 1;
export const MAX_PAIRS_PER_WORKSPACE = PAIR_COLOR_COUNT;
export const DEFAULT_PAIRS_PER_WORKSPACE = 2;

/** Index into the theme's `pairColors`. */
export type PairColorSlot = number;

export interface AgentPair {
  /** The agent the pair was started from; it sits on the left. */
  left: string;
  right: string;
  /** The pair's colour. It stays put while other pairs of the workspace come and go. */
  color: PairColorSlot;
}

/** Pairs by workspace key (`serverId:workspaceId`), in the order they were made. */
export type PairsByWorkspace = Record<string, AgentPair[]>;

/** Who the composer of a paired agent sends to. */
export type PairSendTarget = "self" | "partner" | "both";

const NO_PAIRS: readonly AgentPair[] = [];

export function workspacePairs(
  pairs: PairsByWorkspace,
  workspaceKey: string,
): readonly AgentPair[] {
  return pairs[workspaceKey] ?? NO_PAIRS;
}

/** The pair this agent is in; null when it is not paired in this workspace. */
export function pairOf(
  pairs: PairsByWorkspace,
  workspaceKey: string,
  agentId: string,
): AgentPair | null {
  return (
    workspacePairs(pairs, workspaceKey).find(
      (pair) => pair.left === agentId || pair.right === agentId,
    ) ?? null
  );
}

/** The other agent of the pair this agent is in; null when it is not paired here. */
export function partnerOf(
  pairs: PairsByWorkspace,
  workspaceKey: string,
  agentId: string,
): string | null {
  const pair = pairOf(pairs, workspaceKey, agentId);
  if (!pair) return null;
  return pair.left === agentId ? pair.right : pair.left;
}

/** Every agent already in a pair here: none of them can join another. */
export function pairedAgentIds(pairs: PairsByWorkspace, workspaceKey: string): Set<string> {
  return new Set(workspacePairs(pairs, workspaceKey).flatMap((pair) => [pair.left, pair.right]));
}

export function clampPairsPerWorkspace(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_PAIRS_PER_WORKSPACE;
  return Math.min(MAX_PAIRS_PER_WORKSPACE, Math.max(MIN_PAIRS_PER_WORKSPACE, Math.floor(value)));
}

/** Whether the workspace has room for another pair under the limit. */
export function canAddPair(pairs: PairsByWorkspace, workspaceKey: string, limit: number): boolean {
  return workspacePairs(pairs, workspaceKey).length < clampPairsPerWorkspace(limit);
}

/** The first colour no pair of the workspace is using. */
function freeColor(existing: readonly AgentPair[]): PairColorSlot {
  const used = new Set(existing.map((pair) => pair.color));
  for (let slot = 0; slot < PAIR_COLOR_COUNT; slot += 1) {
    if (!used.has(slot)) return slot;
  }
  return existing.length % PAIR_COLOR_COUNT;
}

/**
 * Pairs two agents. Nothing changes when either agent is already in a pair, or the workspace
 * already holds `limit` pairs: an agent is in one pair at a time.
 */
export function pairAgents(
  pairs: PairsByWorkspace,
  workspaceKey: string,
  left: string,
  right: string,
  limit: number,
): PairsByWorkspace {
  if (!workspaceKey || !left || !right || left === right) return pairs;
  const existing = workspacePairs(pairs, workspaceKey);
  const paired = pairedAgentIds(pairs, workspaceKey);
  if (paired.has(left) || paired.has(right)) return pairs;
  if (!canAddPair(pairs, workspaceKey, limit)) return pairs;
  return { ...pairs, [workspaceKey]: [...existing, { left, right, color: freeColor(existing) }] };
}

/** Ends the pair this agent is in. Other pairs of the workspace stay as they are. */
export function unpairAgent(
  pairs: PairsByWorkspace,
  workspaceKey: string,
  agentId: string,
): PairsByWorkspace {
  const existing = workspacePairs(pairs, workspaceKey);
  const remaining = existing.filter((pair) => pair.left !== agentId && pair.right !== agentId);
  if (remaining.length === existing.length) return pairs;
  return withWorkspacePairs(pairs, workspaceKey, remaining);
}

/** A pair ends when either agent is gone: archived, deleted, or its tab closed for good. */
export function withoutAgents(
  pairs: PairsByWorkspace,
  workspaceKey: string,
  presentAgentIds: ReadonlySet<string>,
): PairsByWorkspace {
  const existing = workspacePairs(pairs, workspaceKey);
  const remaining = existing.filter(
    (pair) => presentAgentIds.has(pair.left) && presentAgentIds.has(pair.right),
  );
  if (remaining.length === existing.length) return pairs;
  return withWorkspacePairs(pairs, workspaceKey, remaining);
}

function withWorkspacePairs(
  pairs: PairsByWorkspace,
  workspaceKey: string,
  next: AgentPair[],
): PairsByWorkspace {
  if (next.length > 0) return { ...pairs, [workspaceKey]: next };
  const { [workspaceKey]: _removed, ...rest } = pairs;
  return rest;
}

/** A pair as saved: version 1 saved one `{ left, right }` per workspace, with no colour. */
export interface StoredAgentPair {
  left: string;
  right: string;
  color?: number;
}

/**
 * Reads saved pairs of either shape: the old single pair per workspace loads as that
 * workspace's one pair. Colours are kept when they are valid and unique; anything else, and
 * any agent named in two pairs, is repaired rather than trusted.
 */
export function normalizeStoredPairs(
  stored: Record<string, StoredAgentPair | StoredAgentPair[]> | undefined,
): PairsByWorkspace {
  const result: PairsByWorkspace = {};
  for (const [workspaceKey, value] of Object.entries(stored ?? {})) {
    const candidates = Array.isArray(value) ? value : [value];
    const kept: AgentPair[] = [];
    const seen = new Set<string>();
    for (const candidate of candidates) {
      const { left, right } = candidate;
      if (!left || !right || left === right || seen.has(left) || seen.has(right)) continue;
      if (kept.length >= MAX_PAIRS_PER_WORKSPACE) break;
      seen.add(left);
      seen.add(right);
      const color = candidate.color;
      const valid =
        typeof color === "number" &&
        Number.isInteger(color) &&
        color >= 0 &&
        color < PAIR_COLOR_COUNT &&
        !kept.some((pair) => pair.color === color);
      kept.push({ left, right, color: valid ? color : -1 });
    }
    // Colours that were missing or clashing take the first free ones, in order.
    for (const pair of kept) {
      if (pair.color === -1) pair.color = freeColor(kept.filter((other) => other.color !== -1));
    }
    if (kept.length > 0) result[workspaceKey] = kept;
  }
  return result;
}
