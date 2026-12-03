import treeKill from "tree-kill";
import { setTimeout as pause } from "node:timers/promises";
import { execCommand } from "./spawn.js";

export interface TreeKillTarget {
  pid?: number;
  exitCode?: number | null;
  signalCode?: NodeJS.Signals | null;
  kill(signal?: NodeJS.Signals | number): boolean;
  once?(event: "exit", listener: () => void): unknown;
}

export interface TerminateWithTreeKillOptions {
  gracefulSignal?: NodeJS.Signals;
  forceSignal?: NodeJS.Signals;
  gracefulTimeoutMs: number;
  forceTimeoutMs?: number;
  onForceSignal?: () => void;
}

export type TerminateWithTreeKillResult =
  | "already-exited"
  | "terminated"
  | "killed"
  | "kill-timeout";

// Injection seam: production wires terminateWithTreeKill; tests wire a fake that
// records which children were terminated as observable state.
export type ProcessTerminator = (
  child: TreeKillTarget,
  options: TerminateWithTreeKillOptions,
) => Promise<TerminateWithTreeKillResult>;

export async function terminateWithTreeKill(
  child: TreeKillTarget,
  options: TerminateWithTreeKillOptions,
): Promise<TerminateWithTreeKillResult> {
  if (isProcessExited(child)) {
    return "already-exited";
  }

  if (process.platform !== "win32" && child.pid && child.pid > 0) {
    return terminatePosixTree(child, options);
  }

  const exitPromise = waitForProcessExit(child);
  await signalProcessTree(child, options.gracefulSignal ?? "SIGTERM");
  if (await waitForExitOrTimeout(exitPromise, options.gracefulTimeoutMs)) {
    return "terminated";
  }

  options.onForceSignal?.();
  await signalProcessTree(child, options.forceSignal ?? "SIGKILL");
  if (options.forceTimeoutMs === undefined) {
    return "killed";
  }
  return (await waitForExitOrTimeout(exitPromise, options.forceTimeoutMs))
    ? "killed"
    : "kill-timeout";
}

interface ProcessSnapshot {
  pid: number;
  parentPid: number;
  startedAt: string;
  state: string;
  command: string;
}

export interface ObservedProcessTree {
  root: ProcessSnapshot;
  processes: ProcessSnapshot[];
}

/** Inspect saved identities in one table read, without signaling or adopting reused PIDs. */
export async function inspectObservedProcessTrees(
  observations: ObservedProcessTree[],
): Promise<Array<"observed-stopped" | "observed-live" | "inspection-unconfirmed">> {
  if (observations.length === 0) return [];
  const rows = await readProcesses();
  const byPid = rows && new Map(rows.map((row) => [row.pid, row]));
  return observations.map((observation) => {
    if (!byPid) return "inspection-unconfirmed";
    let uncertain = false;
    for (const recorded of [observation.root, ...observation.processes]) {
      const current = byPid.get(recorded.pid);
      // A different birth time proves that the saved process has exited. Never
      // inspect or signal descendants of its unrelated replacement.
      if (!current || current.startedAt !== recorded.startedAt || isZombie(current)) continue;
      if (sameProcess(recorded, current)) return "observed-live";
      uncertain = true; // The same process can exec a different binary.
    }
    return uncertain ? "inspection-unconfirmed" : "observed-stopped";
  });
}

export interface ProcessTreeWatch {
  snapshot(): ObservedProcessTree | null;
  subscribe(callback: () => void): () => void;
  stop(): Promise<ObservedProcessTree | null>;
}

interface ProcessTreeWatcher {
  child: TreeKillTarget;
  observation: ObservedProcessTree | null;
  subscribers: Set<() => void>;
}

const processTreeWatchers = new Set<ProcessTreeWatcher>();
let processTreeWatchTimer: NodeJS.Timeout | undefined;
let processTreeWatchSweep: Promise<void> | undefined;

/** Observations identify known workers, never a complete containment boundary. */
export function watchProcessTree(child: TreeKillTarget): ProcessTreeWatch | null {
  if (process.platform === "win32" || !child.pid || child.pid <= 0) return null;
  const watcher: ProcessTreeWatcher = { child, observation: null, subscribers: new Set() };
  processTreeWatchers.add(watcher);
  scheduleProcessTreeSweep(0);
  return {
    snapshot: () => watcher.observation && structuredClone(watcher.observation),
    subscribe(callback) {
      watcher.subscribers.add(callback);
      return () => watcher.subscribers.delete(callback);
    },
    async stop() {
      processTreeWatchers.delete(watcher);
      watcher.subscribers.clear();
      if (processTreeWatchers.size === 0 && processTreeWatchTimer) {
        clearTimeout(processTreeWatchTimer);
        processTreeWatchTimer = undefined;
      }
      await processTreeWatchSweep;
      return watcher.observation;
    },
  };
}

function scheduleProcessTreeSweep(delayMs: number): void {
  if (processTreeWatchTimer || processTreeWatchSweep || processTreeWatchers.size === 0) return;
  processTreeWatchTimer = setTimeout(() => {
    processTreeWatchTimer = undefined;
    processTreeWatchSweep = sweepProcessTrees().finally(() => {
      processTreeWatchSweep = undefined;
      scheduleProcessTreeSweep(1_000);
    });
  }, delayMs);
  processTreeWatchTimer.unref();
}

async function sweepProcessTrees(): Promise<void> {
  // All provider runtimes share one table read per sweep, including idle ones.
  const watchers = [...processTreeWatchers];
  const rows = await readProcesses();
  if (!rows) return;
  for (const watcher of watchers) {
    const prior = watcher.observation;
    if (!prior && isProcessExited(watcher.child)) continue;
    const root = prior?.root ?? rows.find((row) => row.pid === watcher.child.pid);
    if (!root || isZombie(root)) continue;
    const recorded = prior?.processes ?? [root];
    const liveRoots = recorded.filter((row) =>
      rows.some((current) => sameProcess(row, current) && !isZombie(current)),
    );
    // Retain changed identities as uncertainty; never adopt a reused PID.
    const retained = recorded.filter((row) => rows.some((current) => row.pid === current.pid));
    const knownPids = new Set(retained.map((row) => row.pid));
    for (const row of ownedProcesses(
      rows,
      liveRoots.map((owner) => owner.pid),
    )) {
      if (knownPids.has(row.pid)) continue;
      retained.push(row);
      knownPids.add(row.pid);
    }
    watcher.observation = { root, processes: retained };
    if (
      !prior ||
      prior.processes.length !== retained.length ||
      retained.some((row, index) => !sameProcess(row, prior.processes[index]!))
    ) {
      for (const subscriber of watcher.subscribers) subscriber();
    }
  }
}

/** Stop only observed identities, even after their original parent has exited. */
export async function stopObservedProcessTree({
  child,
  observation,
  options,
}: {
  child: TreeKillTarget;
  observation: ObservedProcessTree;
  options: TerminateWithTreeKillOptions;
}): Promise<"observed-stopped" | "cleanup-unconfirmed"> {
  if (child.pid !== observation.root.pid) return "cleanup-unconfirmed";
  const current = await readProcesses();
  if (!current) return "cleanup-unconfirmed";
  // The root header is itself an observed identity. Older or partial inventories
  // can omit it from the retained list; an empty list cannot prove its exit.
  const owned = observation.processes.some((row) => row.pid === observation.root.pid)
    ? [...observation.processes]
    : [observation.root, ...observation.processes];
  const liveRoots = owned.filter((row) =>
    current.some((candidate) => sameProcess(row, candidate) && !isZombie(candidate)),
  );
  const knownPids = new Set(owned.map((row) => row.pid));
  for (const row of ownedProcesses(
    current,
    liveRoots.map((owner) => owner.pid),
  )) {
    if (knownPids.has(row.pid)) continue;
    owned.push(row);
    knownPids.add(row.pid);
  }
  if (owned.length === 0) return "observed-stopped";
  const result = await terminateOwnedPosixTree({
    child,
    options,
    owned,
    initial: current,
    maySignalUninspectedRoot: false,
  });
  return result === "terminated" || result === "killed"
    ? "observed-stopped"
    : "cleanup-unconfirmed";
}

async function readProcesses(pids?: number[]): Promise<ProcessSnapshot[] | null> {
  const selection = pids ? ["-p", pids.join(",")] : ["-A"];
  try {
    const { stdout } = await execCommand(
      "ps",
      [
        ...selection,
        "-ww",
        "-o",
        "pid=",
        "-o",
        "ppid=",
        "-o",
        "lstart=",
        "-o",
        "stat=",
        "-o",
        "comm=",
      ],
      {
        envOverlay: { LC_ALL: "C", LANG: "C" },
        // A cold full-table scan on macOS can exceed one second. Keep it bounded
        // separately from the selected-PID polls used during shutdown waits.
        timeout: pids ? 1_000 : 5_000,
        maxBuffer: 8 * 1024 * 1024,
      },
    );
    const rows: ProcessSnapshot[] = [];
    for (const line of stdout.split("\n")) {
      if (!line.trim()) continue;
      const match = /^\s*(\d+)\s+(\d+)\s+(.{24})\s+(\S+)\s+(.+)$/.exec(line);
      if (!match) return null;
      rows.push({
        pid: Number(match[1]),
        parentPid: Number(match[2]),
        startedAt: match[3]!,
        state: match[4]!,
        command: match[5]!,
      });
    }
    return rows;
  } catch (error) {
    const failure = error as { code?: unknown; stdout?: string; stderr?: string } | null;
    if (pids && failure?.code === 1 && !failure.stdout?.trim() && !failure.stderr?.trim())
      return [];
    return null;
  }
}

function ownedProcesses(rows: ProcessSnapshot[], roots: number[]): ProcessSnapshot[] {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const byParent = new Map<number, number[]>();
  for (const row of rows) {
    const siblings = byParent.get(row.parentPid) ?? [];
    siblings.push(row.pid);
    byParent.set(row.parentPid, siblings);
  }
  const result: ProcessSnapshot[] = [];
  const pending = [...roots];
  const seen = new Set<number>();
  while (pending.length > 0) {
    const pid = pending.shift()!;
    if (seen.has(pid)) continue;
    seen.add(pid);
    const row = byPid.get(pid);
    if (row) result.push(row);
    pending.push(...(byParent.get(pid) ?? []));
  }
  return result;
}

function sameProcess(owned: ProcessSnapshot, current: ProcessSnapshot): boolean {
  return (
    owned.pid === current.pid &&
    owned.startedAt === current.startedAt &&
    owned.command === current.command
  );
}

function isZombie(row: ProcessSnapshot): boolean {
  return row.state.startsWith("Z");
}

async function waitForOwnedExit(owned: ProcessSnapshot[], timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  do {
    const current = await readProcesses(owned.map((row) => row.pid));
    if (current && current.every(isZombie)) return true;
    // Changed identities are never signaled. They also cannot prove that our
    // original writer exited: an observed process can exec a different binary.
    if (Date.now() >= deadline) return false;
    await pause(Math.min(50, Math.max(1, deadline - Date.now())));
  } while (Date.now() < deadline);
  return false;
}

function signalOwned(
  owned: ProcessSnapshot[],
  current: ProcessSnapshot[],
  signal: NodeJS.Signals,
  root: TreeKillTarget,
): void {
  for (let index = owned.length - 1; index >= 0; index -= 1) {
    const row = owned[index]!;
    if (row.pid === root.pid && isProcessExited(root)) continue;
    const live = current.find((candidate) => sameProcess(row, candidate));
    if (!live || isZombie(live)) continue;
    try {
      process.kill(row.pid, signal);
    } catch {
      /* Retain ownership until exit is observed. */
    }
  }
}

async function terminatePosixTree(
  child: TreeKillTarget,
  options: TerminateWithTreeKillOptions,
): Promise<TerminateWithTreeKillResult> {
  // Discover descendants before signaling. Once the parent exits, a fresh
  // parent-PID walk loses detached children that still need forceful cleanup.
  const initial = await readProcesses();
  const owned = initial ? ownedProcesses(initial, [child.pid!]) : [];
  const owner = owned.find((row) => row.pid === child.pid);
  if (!initial || !owner || isZombie(owner)) {
    return terminateUninspectedRoot(child, options);
  }
  return terminateOwnedPosixTree({
    child,
    options,
    owned,
    initial,
    maySignalUninspectedRoot: true,
  });
}

async function terminateOwnedPosixTree({
  child,
  options,
  owned,
  initial,
  maySignalUninspectedRoot,
}: {
  child: TreeKillTarget;
  options: TerminateWithTreeKillOptions;
  owned: ProcessSnapshot[];
  initial: ProcessSnapshot[];
  maySignalUninspectedRoot: boolean;
}): Promise<TerminateWithTreeKillResult> {
  signalOwned(owned, initial, options.gracefulSignal ?? "SIGTERM", child);
  if (await waitForOwnedExit(owned, options.gracefulTimeoutMs)) return "terminated";

  const current = await readProcesses();
  options.onForceSignal?.();
  if (!current) {
    // A saved observation can name a root that has already exited or been
    // reused. It never authorizes an uninspected direct PID signal.
    if (maySignalUninspectedRoot) signalDirectChild(child, options.forceSignal ?? "SIGKILL");
    return "kill-timeout";
  }
  // A surviving child may fork during SIGTERM handling after the root exits.
  // Walk from each still-matching owner before forceful shutdown, not just the
  // original parent PID. Never adopt a replacement process with a reused PID.
  const survivingOwners = owned.filter((row) =>
    current.some((candidate) => sameProcess(row, candidate)),
  );
  const currentOwned = ownedProcesses(
    current,
    survivingOwners.map((row) => row.pid),
  );
  const recordedPids = new Set(owned.map((row) => row.pid));
  for (const row of currentOwned) {
    if (recordedPids.has(row.pid)) continue;
    owned.push(row);
    recordedPids.add(row.pid);
  }
  signalOwned(owned, current, options.forceSignal ?? "SIGKILL", child);
  if (options.forceTimeoutMs === undefined) return "killed";
  return (await waitForOwnedExit(owned, options.forceTimeoutMs)) ? "killed" : "kill-timeout";
}

async function terminateUninspectedRoot(
  child: TreeKillTarget,
  options: TerminateWithTreeKillOptions,
): Promise<"kill-timeout"> {
  const exited = waitForProcessExit(child);
  signalDirectChild(child, options.gracefulSignal ?? "SIGTERM");
  if (!(await waitForExitOrTimeout(exited, options.gracefulTimeoutMs))) {
    options.onForceSignal?.();
    signalDirectChild(child, options.forceSignal ?? "SIGKILL");
    if (options.forceTimeoutMs !== undefined)
      await waitForExitOrTimeout(exited, options.forceTimeoutMs);
  }
  // The parent can be stopped, but without inspection its descendants remain unknown.
  return "kill-timeout";
}

export function signalProcessTree(child: TreeKillTarget, signal: NodeJS.Signals): Promise<void> {
  if (isProcessExited(child)) {
    return Promise.resolve();
  }

  const pid = child.pid;
  if (typeof pid !== "number" || pid <= 0) {
    signalDirectChild(child, signal);
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    treeKill(pid, signal, (error) => {
      if (error) {
        signalDirectChild(child, signal);
      }
      resolve();
    });
  });
}

function signalDirectChild(child: TreeKillTarget, signal: NodeJS.Signals): void {
  if (isProcessExited(child)) return;
  try {
    child.kill(signal);
  } catch {
    // Ignore cleanup races.
  }
}

function isProcessExited(child: TreeKillTarget): boolean {
  return (
    (child.exitCode !== null && child.exitCode !== undefined) ||
    (child.signalCode !== null && child.signalCode !== undefined)
  );
}

function waitForProcessExit(child: TreeKillTarget): Promise<void> {
  if (isProcessExited(child)) {
    return Promise.resolve();
  }
  if (!child.once) {
    return new Promise(() => undefined);
  }

  return new Promise((resolve) => {
    child.once?.("exit", resolve);
  });
}

async function waitForExitOrTimeout(
  exitPromise: Promise<void>,
  timeoutMs: number,
): Promise<boolean> {
  let timer: NodeJS.Timeout | null = null;
  try {
    return await Promise.race([
      exitPromise.then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}
