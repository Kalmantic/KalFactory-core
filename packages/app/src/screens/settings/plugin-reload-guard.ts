const RELOAD_BLOCKING_STATUSES = new Set([
  "forming",
  "running",
  "needs_attention",
  "waiting_for_provider",
]);

export interface ReloadBlocker {
  factoryId: string;
  name: string;
  status: string;
  workspaceId: string | null;
}

export interface ReloadGuardView {
  ok: boolean;
  message: string | null;
  blockers: ReloadBlocker[];
}

export function parseReloadGuard(value: unknown): ReloadGuardView | null {
  if (value === null || typeof value !== "object" || !("ok" in value)) return null;
  if (typeof value.ok !== "boolean") return null;
  const raw = "blockers" in value && Array.isArray(value.blockers) ? value.blockers : [];
  const blockers = raw.flatMap((entry) => {
    const blocker = readBlocker(entry);
    return blocker ? [blocker] : [];
  });
  const message =
    "message" in value && typeof value.message === "string" && value.message.trim()
      ? value.message.trim()
      : null;
  return { ok: value.ok, message, blockers };
}

function readBlocker(value: unknown): ReloadBlocker | null {
  if (value === null || typeof value !== "object") return null;
  if (
    !("factoryId" in value) ||
    typeof value.factoryId !== "string" ||
    value.factoryId.length === 0
  ) {
    return null;
  }
  if (!("name" in value) || typeof value.name !== "string" || value.name.length === 0) return null;
  if (!("status" in value) || typeof value.status !== "string") return null;
  if (!RELOAD_BLOCKING_STATUSES.has(value.status)) return null;
  const workspaceId =
    "workspaceId" in value && typeof value.workspaceId === "string" ? value.workspaceId : null;
  return {
    factoryId: value.factoryId,
    name: value.name,
    status: value.status,
    workspaceId,
  };
}

export function acceptReloadGuard(
  requestedHostId: string,
  currentHostId: string,
  result: ReloadGuardView,
): ReloadGuardView | null {
  if (requestedHostId !== currentHostId) return null;
  return result;
}

export function visibleReloadBlockers(
  blockers: readonly ReloadBlocker[],
  expanded: boolean,
): ReloadBlocker[] {
  if (expanded) return [...blockers];
  return blockers.slice(0, 3);
}

export function reloadGuardTitle(ready: boolean, count: number): { key: string; count?: number } {
  if (ready) return { key: "settings.plugins.reloadGuard.ready" };
  if (count === 1) return { key: "settings.plugins.reloadGuard.titleOne" };
  if (count > 1) return { key: "settings.plugins.reloadGuard.title", count };
  return { key: "settings.plugins.reloadGuard.titleUnknown" };
}

const FACTORY_PLUGIN_ID = "software-factory";

export async function readFactoryReloadBlock(
  pluginId: string,
  invoke: () => Promise<unknown>,
): Promise<ReloadGuardView | null> {
  if (pluginId !== FACTORY_PLUGIN_ID) return null;
  try {
    const parsed = parseReloadGuard(await invoke());
    if (!parsed || parsed.ok) return null;
    return parsed;
  } catch {
    return null;
  }
}
