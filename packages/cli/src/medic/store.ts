import { access, appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { EstimateBookStore, TrackedRun } from "./estimates.js";
import type { LedgerEntry, MedicConfig, MedicState } from "./types.js";

// Medic keeps its records in its own folder so a crashed daemon or plugin cannot touch them
// (R5a). The ledger is appended to, never rewritten (R25); state is rewritten whole for the
// panel to read.

export interface MedicPaths {
  dir: string;
  config: string;
  ledger: string;
  state: string;
  heartbeat: string;
  /** Live runs' first estimates, kept across Medic restarts. */
  estimatesBook: string;
  /** One row per finished run: estimated against actual time. */
  estimatesTable: string;
}

export function medicPaths(openkalsHome: string): MedicPaths {
  const dir = path.join(openkalsHome, "medic");
  return {
    dir,
    config: path.join(dir, "config.json"),
    ledger: path.join(dir, "ledger.jsonl"),
    state: path.join(dir, "state.json"),
    heartbeat: path.join(dir, "heartbeat.json"),
    estimatesBook: path.join(dir, "estimates.json"),
    estimatesTable: path.join(dir, "estimates.md"),
  };
}

export const DEFAULT_MEDIC_CONFIG: MedicConfig = {
  enabled: true,
  leaveAlone: [],
  model: "auto",
  healAfterSeconds: 60,
};
export const HEAL_AFTER_MIN_SECONDS = 30;
export const HEAL_AFTER_MAX_SECONDS = 360;

/** 0 is off; anything else is held between 30 and 360 seconds. */
export function healAfterSeconds(value: unknown): number {
  if (value === 0) return 0;
  if (typeof value !== "number" || !Number.isFinite(value))
    return DEFAULT_MEDIC_CONFIG.healAfterSeconds;
  return Math.min(HEAL_AFTER_MAX_SECONDS, Math.max(HEAL_AFTER_MIN_SECONDS, Math.round(value)));
}
const MODEL_REF = /^[^/\s]+\/[^/\s]+(?:\/[^/\s]+)*$/;

export function parseMedicConfig(raw: unknown): MedicConfig {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_MEDIC_CONFIG };
  const record = raw as Record<string, unknown>;
  return {
    enabled: record.enabled !== false,
    leaveAlone: Array.isArray(record.leaveAlone)
      ? record.leaveAlone.filter((id): id is string => typeof id === "string" && id.length > 0)
      : [],
    model: typeof record.model === "string" && MODEL_REF.test(record.model) ? record.model : "auto",
    healAfterSeconds: healAfterSeconds(record.healAfterSeconds),
  };
}

async function writeAtomic(file: string, text: string): Promise<void> {
  const temp = `${file}.${String(process.pid)}.tmp`;
  await writeFile(temp, text, "utf8");
  await rename(temp, file);
}

export function createMedicStore(paths: MedicPaths) {
  let ready: Promise<unknown> | null = null;
  const ensureDir = () => (ready ??= mkdir(paths.dir, { recursive: true }));

  return {
    paths,
    async readConfig(): Promise<MedicConfig> {
      try {
        return parseMedicConfig(JSON.parse(await readFile(paths.config, "utf8")));
      } catch {
        return { ...DEFAULT_MEDIC_CONFIG };
      }
    },
    async append(entry: LedgerEntry): Promise<void> {
      await ensureDir();
      await appendFile(paths.ledger, `${JSON.stringify(entry)}\n`, "utf8");
    },
    async writeState(state: MedicState): Promise<void> {
      await ensureDir();
      await writeAtomic(paths.state, `${JSON.stringify(state, null, 2)}\n`);
    },
    async writeHeartbeat(pid: number, at: string): Promise<void> {
      await ensureDir();
      await writeAtomic(paths.heartbeat, `${JSON.stringify({ pid, at })}\n`);
    },
  };
}

export type MedicStore = ReturnType<typeof createMedicStore>;

export function createEstimateBookStore(paths: MedicPaths): EstimateBookStore {
  return {
    async load() {
      try {
        return JSON.parse(await readFile(paths.estimatesBook, "utf8")) as Record<
          string,
          TrackedRun
        >;
      } catch {
        return {};
      }
    },
    async save(runs) {
      await mkdir(paths.dir, { recursive: true });
      await writeAtomic(paths.estimatesBook, `${JSON.stringify(runs, null, 2)}\n`);
    },
    async appendRow(row, header) {
      await mkdir(paths.dir, { recursive: true });
      const exists = await access(paths.estimatesTable).then(
        () => true,
        () => false,
      );
      await appendFile(paths.estimatesTable, exists ? row : `${header}${row}`, "utf8");
    },
  };
}
