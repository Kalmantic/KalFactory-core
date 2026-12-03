import { execFile } from "node:child_process";
import { mkdir, open, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { createDirectProviderRuntime, resolveopenKalsHome } from "@openkals/server";
import { createDirectPorts } from "./direct.js";
import { createMedic, type MedicAsk } from "./medic.js";
import { readMachineFacts } from "./resources.js";
import { createDaemonPorts } from "./ports.js";
import { createEstimateBook } from "./estimates.js";
import { claimMedicLock } from "./lock.js";
import { createEstimateBookStore, createMedicStore, medicPaths } from "./store.js";
import type { LedgerEntry } from "./types.js";

// `openkals medic run`: the Medic process. The desktop app starts it with an IPC channel and
// shows its asks; run from a terminal it prints them. It exits with its parent, so it never
// outlives the app that supervises it.

export const MEDIC_ASK_MESSAGE = "openkals:medic:ask";
const DEFAULT_INTERVAL_MS = 30_000;
const HISTORY_ENTRIES = 500;

async function ledgerTail(file: string): Promise<LedgerEntry[]> {
  try {
    const lines = (await readFile(file, "utf8")).trim().split("\n").slice(-HISTORY_ENTRIES);
    return lines.flatMap((line) => {
      try {
        return [JSON.parse(line) as LedgerEntry];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}

const gitCommonDirs = new Map<string, string | null>();

function gitCommonDir(cwd: string): Promise<string | null> {
  const known = gitCommonDirs.get(cwd);
  if (known !== undefined) return Promise.resolve(known);
  return new Promise((resolve) => {
    execFile(
      "git",
      ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"],
      { timeout: 5_000 },
      (error, stdout) => {
        const dir = error ? null : stdout.trim() || null;
        gitCommonDirs.set(cwd, dir);
        resolve(dir);
      },
    );
  });
}

/** The engine checkpoint's last write: the Factory's own measure of when a run last worked. */
async function engineCheckpointTime(cwd: string, factoryId: string): Promise<number | null> {
  const common = await gitCommonDir(cwd);
  if (!common) return null;
  try {
    const file = path.join(common, "openkals", "factories", factoryId, "engine-checkpoint.json");
    return (await stat(file)).mtimeMs;
  } catch {
    return null;
  }
}

const LOG_TAIL_BYTES = 64 * 1024;
const LOG_TAIL_LINES = 40;

/** The end of the daemon's log, for a healer looking at why the daemon stopped. */
async function logTail(file: string): Promise<string[]> {
  const handle = await open(file, "r");
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, LOG_TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    return buffer
      .toString("utf8")
      .split("\n")
      .filter((line) => line.trim())
      .slice(-LOG_TAIL_LINES)
      .map((line) => line.slice(0, 400));
  } finally {
    await handle.close();
  }
}

function say(message: string): void {
  process.stdout.write(`[medic ${new Date().toISOString()}] ${message}\n`);
}

const STOP_GRACE_MS = 5_000;

/**
 * Holds this home's Medic lock, standing by while another live Medic holds it. A Medic that left
 * would be restarted by the app and then reported as stopped, so the second one waits instead and
 * takes over when the first one goes. Returns null when this Medic is told to stop first.
 */
async function holdMedicLock(
  file: string,
  dir: string,
  intervalMs: number,
): Promise<(() => Promise<void>) | null> {
  let claim = await claimMedicLock(file);
  if (claim.ok) return claim.release;
  say(`another Medic (pid ${String(claim.holder)}) already watches ${dir}; standing by`);
  let left = false;
  const leave = new Promise<void>((resolve) => {
    const stop = () => {
      left = true;
      resolve();
    };
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
    if (process.send) process.once("disconnect", stop);
  });
  while (!claim.ok) {
    await Promise.race([leave, new Promise((resolve) => setTimeout(resolve, intervalMs))]);
    if (left) return null;
    claim = await claimMedicLock(file);
  }
  say("the other Medic left; this one takes over");
  return claim.release;
}

export async function runMedic(
  options: { host?: string; intervalMs?: number } = {},
): Promise<void> {
  const home = resolveopenKalsHome();
  const paths = medicPaths(home);
  await mkdir(paths.dir, { recursive: true });
  const interval = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const release = await holdMedicLock(path.join(paths.dir, "medic.lock"), paths.dir, interval);
  if (!release) return;
  const store = createMedicStore(paths);
  const ports = createDaemonPorts({ host: options.host });
  const direct = createDirectPorts(createDirectProviderRuntime({ openkalsHome: home }));
  const notify = (ask: MedicAsk) => {
    if (process.send) process.send({ type: MEDIC_ASK_MESSAGE, ask });
    else say(`${ask.kind === "ask" ? "needs you" : "acted"} · ${ask.title}: ${ask.body}`);
  };
  const medic = createMedic({
    ports,
    store,
    notify,
    history: await ledgerTail(paths.ledger),
    estimates: createEstimateBook({ store: createEstimateBookStore(paths) }),
    machine: () => readMachineFacts(paths.dir),
    lastWorkedAt: (run) => engineCheckpointTime(run.cwd, run.factoryId),
    direct,
    daemonLog: () => logTail(path.join(home, "daemon.log")),
    readHealRequest: async (run) => {
      try {
        const record = JSON.parse(
          await readFile(path.join(run.cwd, ".openfactory", `medic.${run.factoryId}.json`), "utf8"),
        ) as { requestedAt?: unknown };
        return typeof record.requestedAt === "string" ? record.requestedAt : null;
      } catch {
        return null;
      }
    },
  });
  say(`watching every Factory and PR run; records in ${paths.dir}`);

  let stopped = false;
  const tick = async () => {
    if (stopped) return;
    await medic.check().catch((error: unknown) => {
      say(`check failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  };
  const timer = setInterval(() => void tick(), interval);
  // Listen before the first check: it can take a minute while the daemon is down, and a
  // provider runtime Medic loads adds its own SIGTERM listener, which stops the signal from
  // ending the process by itself.
  const done = new Promise<void>((resolve) => {
    const stop = () => {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      // A close that never settles must not keep a stopped Medic from leaving.
      const grace = new Promise<void>((settle) => setTimeout(settle, STOP_GRACE_MS).unref());
      void Promise.race([Promise.allSettled([ports.close(), direct.close()]), grace]).finally(
        resolve,
      );
    };
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
    // Started by the app: leave when the app does.
    if (process.send) process.once("disconnect", stop);
  });
  void tick();
  await done;
  await release();
}
