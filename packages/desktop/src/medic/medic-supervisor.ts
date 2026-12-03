// Keeps the Factory Medic process alive while the app is open (design/factory-medic.md R4a):
// restart on exit, at most three times in ten minutes, then one notification. Medic's death
// never stops a run, so giving up is safe; the Factory's own self-retry carries on.
//
// A Medic that is alive but no longer checking counts as dead: it writes a heartbeat at the
// start of every check, and one that goes stale is killed so the restart above takes over.

export interface SupervisedChild {
  once(event: "exit", listener: (code: number | null, signal: string | null) => void): unknown;
  kill(signal?: NodeJS.Signals): boolean;
}

export interface MedicSupervisorDeps {
  spawn: () => SupervisedChild;
  notify: (message: { title: string; body: string }) => void;
  log: (message: string, details?: Record<string, unknown>) => void;
  now?: () => number;
  schedule?: (run: () => void, ms: number) => void;
  /** When Medic last started a check (its heartbeat), or null when there is none to read. */
  heartbeat?: () => Promise<number | null>;
  /** Runs `check` every `ms` until the returned cancel is called. */
  every?: (check: () => void, ms: number) => () => void;
}

const WINDOW_MS = 10 * 60_000;
const MAX_RESTARTS = 3;
const DELAYS_MS = [1_000, 5_000, 30_000];
/** Medic checks every 30 s; a heartbeat this old means its loop has stopped. */
const STALE_MS = 10 * 60_000;
const WATCH_MS = 60_000;

export function createMedicSupervisor(deps: MedicSupervisorDeps) {
  const now = deps.now ?? Date.now;
  const schedule = deps.schedule ?? ((run, ms) => void setTimeout(run, ms).unref?.());
  const every =
    deps.every ??
    ((check, ms) => {
      const timer = setInterval(check, ms);
      timer.unref?.();
      return () => clearInterval(timer);
    });
  let child: SupervisedChild | null = null;
  let launchedAt = 0;
  let cancelWatch: (() => void) | null = null;
  let stopped = true;
  let restarts: number[] = [];
  let gaveUp = false;

  function launch() {
    if (stopped) return;
    const current = deps.spawn();
    child = current;
    launchedAt = now();
    current.once("exit", (code, signal) => {
      if (child === current) child = null;
      if (stopped) return;
      const at = now();
      restarts = restarts.filter((time) => at - time < WINDOW_MS);
      if (restarts.length >= MAX_RESTARTS) {
        if (!gaveUp) {
          gaveUp = true;
          deps.log("factory medic stopped restarting", { code, signal });
          deps.notify({
            title: "Factory Medic stopped",
            body: "It exited three times in ten minutes, so it was left stopped. Your runs keep going without it. Restart open-Factory to start it again.",
          });
        }
        return;
      }
      const delay = DELAYS_MS[restarts.length] ?? DELAYS_MS.at(-1)!;
      restarts.push(at);
      deps.log("factory medic exited; restarting", { code, signal, delayMs: delay });
      schedule(launch, delay);
    });
  }

  async function watch() {
    const current = child;
    if (stopped || !current || !deps.heartbeat) return;
    const beat = await deps.heartbeat().catch(() => null);
    if (child !== current) return;
    const since = Math.max(beat ?? 0, launchedAt);
    if (now() - since <= STALE_MS) return;
    deps.log("factory medic stopped checking; restarting it", {
      lastCheck: beat === null ? null : new Date(beat).toISOString(),
    });
    // The exit that follows restarts it through the same budget as a crash.
    current.kill("SIGKILL");
  }

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      gaveUp = false;
      launch();
      cancelWatch ??= every(() => void watch(), WATCH_MS);
    },
    stop() {
      stopped = true;
      cancelWatch?.();
      cancelWatch = null;
      child?.kill("SIGTERM");
      child = null;
    },
    get running() {
      return child !== null;
    },
  };
}
