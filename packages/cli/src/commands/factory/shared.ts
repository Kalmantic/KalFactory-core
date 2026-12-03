import type { CommandError } from "../../output/index.js";
import { withPluginRpcClient } from "../plugin/shared.js";

export const FACTORY_PLUGIN_ID = "software-factory";

export interface OccupyingFactoryRow {
  factoryId: string;
  name: string;
  status: string;
  occupiesSlot: boolean;
  cwd: string;
  workspaceId: string | null;
}

export function parseOccupyingFactories(output: unknown): OccupyingFactoryRow[] {
  if (!output || typeof output !== "object" || !("occupying" in output)) {
    return [];
  }
  const occupying = (output as { occupying: unknown }).occupying;
  if (!Array.isArray(occupying)) {
    return [];
  }
  const rows: OccupyingFactoryRow[] = [];
  for (const item of occupying) {
    const parsed = parseOccupyingFactory(item);
    if (parsed) {
      rows.push(parsed);
    }
  }
  return rows;
}

function parseOccupyingFactory(item: unknown): OccupyingFactoryRow | null {
  if (!item || typeof item !== "object") {
    return null;
  }
  const record = item as Record<string, unknown>;
  if (typeof record.factoryId !== "string" || record.factoryId.length === 0) {
    return null;
  }
  if (typeof record.cwd !== "string" || record.cwd.length === 0) {
    return null;
  }
  if (typeof record.name !== "string" || record.name.trim().length === 0) {
    return null;
  }
  return {
    factoryId: record.factoryId,
    name: record.name.trim(),
    status: typeof record.status === "string" ? record.status : "unknown",
    occupiesSlot: record.occupiesSlot !== false && record.status === "running",
    cwd: record.cwd,
    workspaceId: typeof record.workspaceId === "string" ? record.workspaceId : null,
  };
}

export function runningFactories(rows: readonly OccupyingFactoryRow[]): OccupyingFactoryRow[] {
  return rows.filter((row) => row.occupiesSlot);
}

export function matchFactory(
  rows: readonly OccupyingFactoryRow[],
  selector: string,
): OccupyingFactoryRow | null {
  const exact = rows.find((row) => row.factoryId === selector);
  if (exact) {
    return exact;
  }
  const byName = rows.filter((row) => row.name.toLowerCase() === selector.toLowerCase());
  if (byName.length === 1) {
    return byName[0] ?? null;
  }
  const byCwd = rows.filter((row) => row.cwd === selector || row.cwd.endsWith(selector));
  if (byCwd.length === 1) {
    return byCwd[0] ?? null;
  }
  return null;
}

export async function loadOccupyingFactories(host?: string): Promise<OccupyingFactoryRow[]> {
  const output = await withPluginRpcClient(host, (client) =>
    client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.settings.get", {}),
  );
  return parseOccupyingFactories(output);
}

export async function sendFactoryCommand(input: {
  host?: string;
  factory: OccupyingFactoryRow;
  kind: "archive" | "pause" | "resume" | "recover";
}): Promise<unknown> {
  return withPluginRpcClient(input.host, async (client) => {
    const snapshotOutput = await client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.snapshot", {
      cwd: input.factory.cwd,
      workspaceId: input.factory.workspaceId ?? undefined,
      factoryId: input.factory.factoryId,
    });
    const revision = readRevision(snapshotOutput);
    return client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.command", {
      cwd: input.factory.cwd,
      workspaceId: input.factory.workspaceId ?? undefined,
      factoryId: input.factory.factoryId,
      command: {
        id: `cli_${input.kind}_${Date.now()}`,
        expectedRevision: revision,
        kind: input.kind,
      },
    });
  });
}

function readRevision(output: unknown): number {
  if (!output || typeof output !== "object" || !("snapshot" in output)) {
    return 0;
  }
  const snapshot = (output as { snapshot: unknown }).snapshot;
  if (!snapshot || typeof snapshot !== "object" || !("revision" in snapshot)) {
    return 0;
  }
  return typeof snapshot.revision === "number" && snapshot.revision >= 0 ? snapshot.revision : 0;
}

export function factoryNotFound(selector: string): CommandError {
  return {
    code: "FACTORY_NOT_FOUND",
    message: `No live Factory matches ${selector}. Run openkals factory ls.`,
  };
}
