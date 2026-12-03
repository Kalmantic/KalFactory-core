// Keeps the desktop-managed daemon up without the user restarting it.
//
// The daemon's supervisor already restarts a worker that crashes. This covers what the
// supervisor cannot: the supervisor itself gone with its pid lock left behind, and a daemon
// that is alive but no longer answering. A clean stop (quit, update, settings, restart) removes
// the pid lock, so it reads as stopped and is never undone here. Factory runs re-attach to the
// restarted daemon by themselves.

export type DaemonHealth = "healthy" | "stopped" | "crashed" | "unresponsive";
export type DaemonRestartKind = "crashed" | "unresponsive";

export interface DaemonWatchdogDeps {
  probe: () => Promise<DaemonHealth>;
  /** Resolves false when built-in daemon management is off and nothing was restarted. */
  restart: (kind: DaemonRestartKind) => Promise<boolean>;
  notify: (message: { title: string; body: string }) => void;
  log: (message: string, details?: Record<string, unknown>) => void;
  now?: () => number;
}

/** A daemon this long without answering is treated as hung, not busy. */
export const UNRESPONSIVE_RESTART_MS = 2 * 60_000;
const RESTART_WINDOW_MS = 10 * 60_000;
const MAX_RESTARTS_PER_WINDOW = 3;

const RESTARTED_BODY: Record<DaemonRestartKind, string> = {
  crashed:
    "Its engine stopped unexpectedly and was started again. Running Factory runs pick up where they left off.",
  unresponsive:
    "Its engine stopped responding and was started again. Running Factory runs pick up where they left off.",
};

export function createDaemonWatchdog(deps: DaemonWatchdogDeps) {
  const now = deps.now ?? Date.now;
  let restarts: number[] = [];
  let unresponsiveSince: number | null = null;
  let gaveUp = false;
  let inFlight = false;

  async function restart(kind: DaemonRestartKind, at: number): Promise<void> {
    restarts = restarts.filter((time) => at - time < RESTART_WINDOW_MS);
    if (restarts.length >= MAX_RESTARTS_PER_WINDOW) {
      if (!gaveUp) {
        gaveUp = true;
        deps.log("daemon watchdog stopped restarting", { restarts: restarts.length, kind });
        deps.notify({
          title: "open-Factory needs you",
          body: "Its engine stopped three times in ten minutes, so it was left stopped. Open open-Factory to start it and see the log.",
        });
      }
      return;
    }
    restarts.push(at);
    deps.log("daemon watchdog restarting daemon", { kind, attempt: restarts.length });
    try {
      const restarted = await deps.restart(kind);
      if (!restarted) return;
      unresponsiveSince = null;
      deps.notify({ title: "open-Factory restarted", body: RESTARTED_BODY[kind] });
    } catch (error) {
      deps.log("daemon watchdog restart failed", {
        kind,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async function tick(): Promise<void> {
    if (inFlight) return;
    inFlight = true;
    try {
      const health = await deps.probe();
      const at = now();
      if (health === "healthy" || health === "stopped") {
        unresponsiveSince = null;
        if (health === "healthy") gaveUp = false;
        return;
      }
      if (health === "crashed") {
        await restart("crashed", at);
        return;
      }
      unresponsiveSince ??= at;
      if (at - unresponsiveSince >= UNRESPONSIVE_RESTART_MS) await restart("unresponsive", at);
    } finally {
      inFlight = false;
    }
  }

  return { tick };
}
