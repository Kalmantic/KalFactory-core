/** The read-only Factory sidebar wire projection. Sample-design figures never enter this model. */
export const FACTORY_SIDEBAR_STATUSES = [
  "forming",
  "running",
  "needs_attention",
  "waiting_for_provider",
  "verified",
  "verified_with_gaps",
  "delivered_single_path",
  "failed",
  "archived",
] as const;

export type FactorySidebarStatus = (typeof FACTORY_SIDEBAR_STATUSES)[number];
export type FactorySidebarCoverage = "complete" | "partial" | "unavailable";
export type FactorySidebarAttention = "approval" | "blocked" | "other" | null;
export type FactorySidebarMode = "pull_request" | "greenfield_product";

export interface FactorySidebarRow {
  serverId: string;
  factoryId: string;
  workspaceId: string | null;
  cwd: string;
  name: string;
  revision: number;
  status: FactorySidebarStatus;
  /** Older Factory bundles and saved runs may not identify a flow. */
  mode?: FactorySidebarMode | null;
  engineAttached: boolean;
  occupiesSlot: boolean | null;
  pendingDecisionId: string | null;
  pendingDecisionQuestion: string | null;
  stageLabel: string | null;
  lastActivityAt: string | null;
  attentionAgents: { agentId: string; stationId: string; stationLabel: string }[];
}

export interface FactorySidebarHostSummary {
  serverId: string;
  coverage: FactorySidebarCoverage;
  rows: FactorySidebarRow[];
  errorCount: number;
}

/** The attention contribution arrived with the sidebar RPC; older bundles keep legacy navigation. */
export function factorySidebarCapableHostIds(
  plugins: readonly {
    id: string;
    serverId: string;
    surfaces: readonly { id: string }[];
  }[],
  selectedHostIds: readonly string[],
): string[] {
  const selected = new Set(selectedHostIds);
  return [
    ...new Set(
      plugins
        .filter(
          (plugin) =>
            plugin.id === "software-factory" &&
            plugin.surfaces.some((surface) => surface.id === "attention") &&
            (selected.size === 0 || selected.has(plugin.serverId)),
        )
        .map((plugin) => plugin.serverId),
    ),
  ].sort();
}

const statuses = new Set<string>(FACTORY_SIDEBAR_STATUSES);
const approvalDecisions = new Set([
  "accept_plan",
  "accept_gap",
  "paid_dependency",
  "confirm_recovery",
]);
const blockedDecisions = new Set(["station_failed", "review_exhausted", "waiting_for_provider"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nullableString(value: unknown): string | null | undefined {
  return value === null || (typeof value === "string" && value.length > 0) ? value : undefined;
}

function hasValidOptionalMetadata(value: Record<string, unknown>): boolean {
  return (
    isValidMode(value.mode) &&
    nullableString(value.workspaceId) !== undefined &&
    nullableString(value.pendingDecisionId) !== undefined &&
    nullableString(value.pendingDecisionQuestion) !== undefined &&
    nullableString(value.stageLabel) !== undefined &&
    nullableString(value.lastActivityAt) !== undefined
  );
}

function isValidMode(value: unknown): value is FactorySidebarMode | null | undefined {
  return (
    value === undefined ||
    value === null ||
    value === "pull_request" ||
    value === "greenfield_product"
  );
}

function hasValidOccupancy(occupiesSlot: unknown, engineAttached: unknown): boolean {
  return (
    typeof engineAttached === "boolean" &&
    (occupiesSlot === null || typeof occupiesSlot === "boolean") &&
    (occupiesSlot !== true || engineAttached === true)
  );
}

function parseAttentionAgents(value: unknown): FactorySidebarRow["attentionAgents"] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const seen = new Set<string>();
  const agents: FactorySidebarRow["attentionAgents"] = [];
  for (const item of value) {
    if (
      !isRecord(item) ||
      typeof item.agentId !== "string" ||
      item.agentId.length === 0 ||
      typeof item.stationId !== "string" ||
      item.stationId.length === 0 ||
      typeof item.stationLabel !== "string" ||
      item.stationLabel.length === 0 ||
      seen.has(item.agentId)
    ) {
      return null;
    }
    seen.add(item.agentId);
    agents.push({
      agentId: item.agentId,
      stationId: item.stationId,
      stationLabel: item.stationLabel,
    });
  }
  return agents;
}

function parseRow(value: unknown, serverId: string): FactorySidebarRow | null {
  if (!isRecord(value)) return null;
  const {
    factoryId,
    workspaceId,
    cwd,
    name,
    revision,
    status,
    mode,
    engineAttached,
    occupiesSlot,
    pendingDecisionId,
    pendingDecisionQuestion,
    stageLabel,
    lastActivityAt,
  } = value;
  const attentionAgents = parseAttentionAgents(value.attentionAgents);
  if (
    attentionAgents === null ||
    typeof factoryId !== "string" ||
    !factoryId.startsWith("factory_") ||
    typeof cwd !== "string" ||
    cwd.length === 0 ||
    typeof name !== "string" ||
    name.length === 0 ||
    typeof revision !== "number" ||
    !Number.isInteger(revision) ||
    revision < 0 ||
    typeof status !== "string" ||
    !statuses.has(status) ||
    !hasValidOccupancy(occupiesSlot, engineAttached) ||
    !hasValidOptionalMetadata(value)
  ) {
    return null;
  }
  return {
    serverId,
    factoryId,
    workspaceId: workspaceId as string | null,
    cwd,
    name,
    revision,
    status: status as FactorySidebarStatus,
    mode: (mode ?? null) as FactorySidebarMode | null,
    engineAttached: engineAttached as boolean,
    occupiesSlot: occupiesSlot as boolean | null,
    pendingDecisionId: pendingDecisionId as string | null,
    pendingDecisionQuestion: pendingDecisionQuestion as string | null,
    stageLabel: stageLabel as string | null,
    lastActivityAt: lastActivityAt as string | null,
    attentionAgents,
  };
}

export function parseFactorySidebarSummary(
  value: unknown,
  serverId: string,
): FactorySidebarHostSummary {
  if (
    !isRecord(value) ||
    value.schemaVersion !== 1 ||
    !Array.isArray(value.rows) ||
    !Array.isArray(value.errors) ||
    !value.errors.every(
      (error) =>
        isRecord(error) &&
        (error.cwd === null || (typeof error.cwd === "string" && error.cwd.length > 0)) &&
        (error.factoryId === null ||
          (typeof error.factoryId === "string" && error.factoryId.startsWith("factory_"))) &&
        typeof error.code === "string" &&
        typeof error.message === "string" &&
        error.message.length > 0,
    ) ||
    typeof value.observedAt !== "string" ||
    Number.isNaN(Date.parse(value.observedAt))
  ) {
    return { serverId, coverage: "unavailable", rows: [], errorCount: 1 };
  }
  const coverage = value.coverage;
  if (coverage !== "complete" && coverage !== "partial" && coverage !== "unavailable") {
    return { serverId, coverage: "unavailable", rows: [], errorCount: 1 };
  }
  const rows = value.rows.map((row) => parseRow(row, serverId));
  const malformed = rows.filter((row) => row === null).length;
  // Factory IDs are scoped to a repository, not to the whole host.
  const byRepositoryAndFactoryId = new Map<string, FactorySidebarRow>();
  for (const row of rows) {
    if (!row) continue;
    const key = `${row.cwd}\0${row.factoryId}`;
    const previous = byRepositoryAndFactoryId.get(key);
    if (!previous || row.revision > previous.revision) {
      byRepositoryAndFactoryId.set(key, row);
    }
  }
  return {
    serverId,
    coverage:
      (malformed > 0 || value.errors.length > 0) && coverage === "complete" ? "partial" : coverage,
    rows: [...byRepositoryAndFactoryId.values()],
    errorCount: value.errors.length + malformed,
  };
}

export function factorySidebarAttention(row: FactorySidebarRow): FactorySidebarAttention {
  if (row.status === "failed") return "other";
  if (row.status !== "needs_attention" && row.status !== "waiting_for_provider") {
    return (row.status === "running" || row.status === "forming") && row.attentionAgents.length > 0
      ? "other"
      : null;
  }
  if (row.pendingDecisionId && approvalDecisions.has(row.pendingDecisionId)) return "approval";
  if (row.pendingDecisionId && blockedDecisions.has(row.pendingDecisionId)) return "blocked";
  return "other";
}

export function factorySidebarPriority(row: FactorySidebarRow): number {
  const attention = factorySidebarAttention(row);
  if (attention === "blocked") return 0;
  if (attention === "approval") return 1;
  if (attention === "other") return 2;
  if (row.status === "failed") return 3;
  if (row.status === "running" && row.occupiesSlot === true) return 4;
  if (row.status === "forming") return 5;
  if (row.status === "verified" || row.status === "verified_with_gaps") return 6;
  if (row.status === "delivered_single_path") return 7;
  return 8;
}

export function sortFactorySidebarRows(rows: readonly FactorySidebarRow[]): FactorySidebarRow[] {
  return [...rows].sort(
    (left, right) =>
      factorySidebarPriority(left) - factorySidebarPriority(right) ||
      left.name.localeCompare(right.name) ||
      left.serverId.localeCompare(right.serverId) ||
      left.factoryId.localeCompare(right.factoryId),
  );
}

/** Apply the sidebar's explicit project/search/label scope without treating excluded rows as missing data. */
export function scopeFactorySidebarSummaries(
  summaries: readonly FactorySidebarHostSummary[],
  visibleWorkspaceKeys: ReadonlySet<string>,
  restrictProjects: boolean,
): FactorySidebarHostSummary[] {
  if (!restrictProjects) return [...summaries];
  return summaries.map((summary) => ({
    ...summary,
    rows: summary.rows.filter(
      (row) =>
        row.workspaceId !== null && visibleWorkspaceKeys.has(`${row.serverId}:${row.workspaceId}`),
    ),
  }));
}

export function factorySidebarCounts(summaries: readonly FactorySidebarHostSummary[]): {
  coverage: FactorySidebarCoverage;
  needsAttention: number | null;
  waitingOnApproval: number | null;
  blocked: number | null;
  running: number | null;
} {
  if (summaries.length === 0 || summaries.some((summary) => summary.coverage === "unavailable")) {
    return {
      coverage: "unavailable",
      needsAttention: null,
      waitingOnApproval: null,
      blocked: null,
      running: null,
    };
  }
  const coverage = summaries.every((summary) => summary.coverage === "complete")
    ? "complete"
    : "partial";
  const rows = summaries.flatMap((summary) => summary.rows);
  const attention = rows.map(factorySidebarAttention);
  const counts: ReturnType<typeof factorySidebarCounts> = {
    coverage,
    needsAttention: attention.filter((kind) => kind !== null).length,
    waitingOnApproval: attention.filter((kind) => kind === "approval").length,
    blocked: attention.filter((kind) => kind === "blocked").length,
    running: rows.filter(
      (row) =>
        row.status === "running" &&
        row.engineAttached &&
        row.occupiesSlot === true &&
        !row.pendingDecisionId,
    ).length,
  };
  return coverage === "complete"
    ? counts
    : {
        coverage,
        needsAttention: null,
        waitingOnApproval: null,
        blocked: null,
        running: null,
      };
}
