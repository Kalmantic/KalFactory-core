const LOCKED_STATUSES = new Set(["running", "needs_attention", "damaged"]);

export interface FactoryStorageRow {
  factoryId: string;
  name: string;
  status: string;
  selectable: boolean;
  selected: boolean;
  cwd: string | null;
  agentCount: number | null;
  workspaceCount: number | null;
  estimatedBytes: number | null;
  archived: boolean;
}

export interface FactoryStorageScanView {
  suggested: FactoryStorageRow[];
  keep: FactoryStorageRow[];
}

export type FactoryStorageScanStatus = "loading" | "refreshing" | "offline" | "failed" | "ready";
export type StorageReviewUnavailableReason =
  | "loading"
  | "refreshing"
  | "offline"
  | "failed"
  | "empty"
  | "noSelectable"
  | "noneSelected";

export function selectStorageReviewAvailability(input: {
  status: FactoryStorageScanStatus;
  scan: FactoryStorageScanView | null;
}): { enabled: boolean; reason: StorageReviewUnavailableReason | null } {
  if (input.status !== "ready") return { enabled: false, reason: input.status };
  const rows = input.scan ? [...input.scan.suggested, ...input.scan.keep] : [];
  if (rows.length === 0) return { enabled: false, reason: "empty" };
  if (!rows.some((row) => row.selectable)) return { enabled: false, reason: "noSelectable" };
  if (!rows.some((row) => row.selectable && row.selected)) {
    return { enabled: false, reason: "noneSelected" };
  }
  return { enabled: true, reason: null };
}

export function parseFactoryStorageScan(value: unknown): FactoryStorageScanView | null {
  if (value === null || typeof value !== "object" || !("ok" in value) || value.ok !== true) {
    return null;
  }
  if (!("suggested" in value) || !("keep" in value)) return null;
  const suggested = readRows(value.suggested);
  const keep = readRows(value.keep);
  if (!suggested || !keep) return null;
  return { suggested, keep };
}

function readRows(value: unknown): FactoryStorageRow[] | null {
  if (!Array.isArray(value)) return null;
  const rows: FactoryStorageRow[] = [];
  for (const entry of value) {
    const row = readRow(entry);
    if (!row) return null;
    rows.push(row);
  }
  return rows;
}

function readRow(value: unknown): FactoryStorageRow | null {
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
  const locked = LOCKED_STATUSES.has(value.status);
  const selectable = !locked && "selectable" in value && value.selectable === true;
  const selected = selectable && "selected" in value && value.selected === true;
  const cwd = "cwd" in value && typeof value.cwd === "string" ? value.cwd : null;
  return {
    factoryId: value.factoryId,
    name: value.name,
    status: value.status,
    selectable,
    selected,
    cwd,
    agentCount: readCount(value, "agentCount"),
    workspaceCount: readCount(value, "workspaceCount"),
    estimatedBytes: readCount(value, "estimatedBytes"),
    archived: "archived" in value && value.archived === true,
  };
}

function readCount(value: object, key: string): number | null {
  if (!(key in value)) return null;
  const count = value[key as keyof typeof value];
  return typeof count === "number" && Number.isInteger(count) && count >= 0 ? count : null;
}

export function keepStorageSelection(
  previous: FactoryStorageScanView | null,
  next: FactoryStorageScanView,
): FactoryStorageScanView {
  if (!previous) return next;
  const selected = new Set(
    [...previous.suggested, ...previous.keep]
      .filter((row) => row.selected)
      .map((row) => row.factoryId),
  );
  const apply = (row: FactoryStorageRow): FactoryStorageRow =>
    row.selectable && selected.has(row.factoryId) ? { ...row, selected: true } : row;
  return { suggested: next.suggested.map(apply), keep: next.keep.map(apply) };
}

export interface FactoryDiskUsageView {
  factoryId: string;
  state: "ready" | "unavailable" | "cancelled" | "incomplete";
  estimate: boolean;
  totalBytes: number | null;
  productBytes: number | null;
  worktreeBytes: number | null;
  evidenceBytes: number | null;
  otherBytes: number | null;
}

export function parseFactoryDiskUsage(value: unknown): FactoryDiskUsageView | null {
  if (value === null || typeof value !== "object") return null;
  if (!("factoryId" in value) || typeof value.factoryId !== "string") return null;
  if (!("state" in value) || typeof value.state !== "string") return null;
  if (
    value.state !== "ready" &&
    value.state !== "unavailable" &&
    value.state !== "cancelled" &&
    value.state !== "incomplete"
  ) {
    return null;
  }
  return {
    factoryId: value.factoryId,
    state: value.state,
    estimate: "estimate" in value && value.estimate === true,
    totalBytes: readBytes(value, "totalBytes"),
    productBytes: readBytes(value, "productBytes"),
    worktreeBytes: readBytes(value, "worktreeBytes"),
    evidenceBytes: readBytes(value, "evidenceBytes"),
    otherBytes: readBytes(value, "otherBytes"),
  };
}

function readBytes(value: object, key: string): number | null {
  if (!(key in value)) return null;
  const bytes = value[key as keyof typeof value];
  return typeof bytes === "number" && bytes >= 0 ? bytes : null;
}

export function formatDiskBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  const megabytes = bytes / (1024 * 1024);
  return `${megabytes.toFixed(1)} MB`;
}

export interface FactoryArchiveResult {
  completed: string[];
  untouched: string[];
}

export function parseFactoryArchive(value: unknown): FactoryArchiveResult | null {
  if (value === null || typeof value !== "object" || !("ok" in value) || value.ok !== true) {
    return null;
  }
  const completed =
    "completed" in value && Array.isArray(value.completed)
      ? value.completed.filter((id): id is string => typeof id === "string" && id.length > 0)
      : [];
  const untouched =
    "untouched" in value && Array.isArray(value.untouched)
      ? value.untouched.flatMap((entry) => {
          if (entry === null || typeof entry !== "object" || !("factoryId" in entry)) return [];
          return typeof entry.factoryId === "string" && entry.factoryId.length > 0
            ? [entry.factoryId]
            : [];
        })
      : [];
  return { completed, untouched };
}

export function storageReviewLines(
  rows: readonly FactoryStorageRow[],
): Array<{ factoryId: string; line: string }> {
  return selectedStorageRows(rows).map((row) => ({
    factoryId: row.factoryId,
    line: row.cwd ? `${row.name} — ${row.cwd}` : row.name,
  }));
}

export interface StorageReviewSummary {
  factoryCount: number;
  agentCount: number | null;
  workspaceCount: number | null;
  bytes: number | null;
  bytesAreEstimate: boolean;
  directories: Array<{ factoryId: string; cwd: string }>;
  archived: boolean;
}

export function storageReviewSummary(input: {
  rows: readonly FactoryStorageRow[];
  usageById: Readonly<Record<string, FactoryDiskUsageView | "calculating" | undefined>>;
}): StorageReviewSummary {
  const selected = selectedStorageRows(input.rows);
  const measured = selected.map((row) => measuredUsage(input.usageById[row.factoryId]));
  const measuredBytes = measured.every((usage) => usage !== null)
    ? measured.reduce((total, usage) => total + (usage?.totalBytes ?? 0), 0)
    : null;
  const scanBytes = sumKnown(selected.map((row) => row.estimatedBytes));
  const bytes = measuredBytes ?? scanBytes;
  return {
    factoryCount: selected.length,
    agentCount: sumKnown(selected.map((row) => row.agentCount)),
    workspaceCount: sumKnown(selected.map((row) => row.workspaceCount)),
    bytes,
    bytesAreEstimate:
      bytes !== null && (measuredBytes === null || measured.some((usage) => usage?.estimate)),
    directories: selected.flatMap((row) =>
      row.cwd ? [{ factoryId: row.factoryId, cwd: row.cwd }] : [],
    ),
    archived: selected.length > 0 && selected.every((row) => row.archived),
  };
}

function selectedStorageRows(rows: readonly FactoryStorageRow[]): FactoryStorageRow[] {
  return rows.filter((row) => row.selectable && row.selected);
}

function measuredUsage(
  usage: FactoryDiskUsageView | "calculating" | undefined,
): FactoryDiskUsageView | null {
  if (!usage || usage === "calculating" || usage.state !== "ready" || usage.totalBytes === null) {
    return null;
  }
  return usage;
}

function sumKnown(values: ReadonlyArray<number | null>): number | null {
  let total = 0;
  for (const value of values) {
    if (value === null) return null;
    total += value;
  }
  return total;
}
