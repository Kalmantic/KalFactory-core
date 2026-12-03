import type { RunHealth, RunRef } from "./types.js";

// Estimated against actual run time, one row per finished run, in `medic/estimates.md`. Nothing
// shows it yet; the rows are for tuning the Floor's estimates later. Medic is the one process
// that watches every run from start to finish, so it keeps the book.

export interface TrackedRun {
  factoryId: string;
  name: string;
  mode: string | null;
  firstSeenAt: string;
  startedAt: string | null;
  /** Whole-run estimate when Medic first saw it: remaining plus minutes already spent. */
  firstEstimateMinutes: number | null;
  lastEstimateMinutes: number | null;
  stations: Record<string, { label: string; estimateMinutes: number | null }>;
  heals: number;
}

export interface EstimateBookStore {
  load(): Promise<Record<string, TrackedRun>>;
  save(runs: Record<string, TrackedRun>): Promise<void>;
  appendRow(row: string, header: string): Promise<void>;
}

export const ESTIMATES_HEADER = `# Estimated vs actual run time

Factory Medic adds a row when a run finishes. Times are minutes. **Estimate** is the Floor's estimate of the whole run when Medic first saw it (remaining work plus time already spent); **Last estimate** is the same figure just before the run finished. **Wall** runs from the first station's start to the finish; **Working** is the stations' own time.

| Finished | Run | Kind | Outcome | Estimate | Last estimate | Wall | Working | Wall ÷ estimate | Stations, estimate → actual | Medic heals |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
`;

function spent(health: RunHealth): number {
  return health.stations.reduce((sum, station) => sum + (station.spentMinutes ?? 0), 0);
}

function wholeEstimate(health: RunHealth): number | null {
  if (health.estimateMinutes === null || health.estimateMinutes === undefined) return null;
  return health.estimateMinutes + spent(health);
}

function cell(value: number | null): string {
  return value === null ? "–" : String(Math.round(value));
}

function escape(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}

export function estimateRow(input: {
  tracked: TrackedRun;
  health: RunHealth | null;
  outcome: string;
  finishedAt: number;
}): string {
  const { tracked, health } = input;
  const started = Date.parse(tracked.startedAt ?? health?.startedAt ?? tracked.firstSeenAt);
  const wall = Number.isFinite(started) ? (input.finishedAt - started) / 60_000 : null;
  const working = health ? spent(health) : null;
  const ratio =
    wall !== null && tracked.firstEstimateMinutes
      ? (wall / tracked.firstEstimateMinutes).toFixed(2)
      : "–";
  const stations = Object.entries(tracked.stations)
    .map(([id, station]) => {
      const actual = health?.stations.find((entry) => entry.id === id)?.spentMinutes ?? null;
      return `${escape(station.label)} ${cell(station.estimateMinutes)} → ${cell(actual)}`;
    })
    .join(", ");
  const kind = tracked.mode === "pull_request" ? "PR" : "new";
  const finished = new Date(input.finishedAt).toISOString().slice(0, 16).replace("T", " ");
  return `| ${finished} | ${escape(tracked.name)} | ${kind} | ${input.outcome} | ${cell(tracked.firstEstimateMinutes)} | ${cell(tracked.lastEstimateMinutes)} | ${cell(wall)} | ${cell(working)} | ${ratio} | ${stations || "–"} | ${String(tracked.heals)} |\n`;
}

export function createEstimateBook(deps: { store: EstimateBookStore; now?: () => number }) {
  const now = deps.now ?? Date.now;
  let runs: Record<string, TrackedRun> | null = null;
  const loaded = async (): Promise<Record<string, TrackedRun>> =>
    (runs ??= await deps.store.load().catch((): Record<string, TrackedRun> => ({})));

  return {
    async tracks(factoryId: string): Promise<boolean> {
      return factoryId in (await loaded());
    },
    /** Called on every check of a live run. */
    async observe(run: RunRef, health: RunHealth): Promise<void> {
      const book = await loaded();
      const known = book[run.factoryId];
      const estimate = wholeEstimate(health);
      if (!known) {
        book[run.factoryId] = {
          factoryId: run.factoryId,
          name: run.name,
          mode: health.mode ?? null,
          firstSeenAt: new Date(now()).toISOString(),
          startedAt: health.startedAt ?? null,
          firstEstimateMinutes: estimate,
          lastEstimateMinutes: estimate,
          stations: Object.fromEntries(
            health.stations.map((station) => [
              station.id,
              {
                label: station.label,
                estimateMinutes:
                  station.remainingMinutes === null
                    ? null
                    : station.remainingMinutes + (station.spentMinutes ?? 0),
              },
            ]),
          ),
          heals: 0,
        };
        await deps.store.save(book);
        return;
      }
      const startedAt = known.startedAt ?? health.startedAt ?? null;
      const firstEstimate = known.firstEstimateMinutes ?? estimate;
      if (
        estimate !== known.lastEstimateMinutes ||
        startedAt !== known.startedAt ||
        firstEstimate !== known.firstEstimateMinutes
      ) {
        book[run.factoryId] = {
          ...known,
          startedAt,
          firstEstimateMinutes: firstEstimate,
          lastEstimateMinutes: estimate ?? known.lastEstimateMinutes,
        };
        await deps.store.save(book);
      }
    },
    async healed(factoryId: string): Promise<void> {
      const book = await loaded();
      const known = book[factoryId];
      if (!known) return;
      book[factoryId] = { ...known, heals: known.heals + 1 };
      await deps.store.save(book);
    },
    /** Called once when a tracked run leaves the live set; writes its row and forgets it. */
    async finish(run: RunRef, health: RunHealth | null): Promise<void> {
      const book = await loaded();
      const tracked = book[run.factoryId];
      if (!tracked) return;
      await deps.store.appendRow(
        estimateRow({ tracked, health, outcome: run.status, finishedAt: now() }),
        ESTIMATES_HEADER,
      );
      delete book[run.factoryId];
      await deps.store.save(book);
    },
  };
}

export type EstimateBook = ReturnType<typeof createEstimateBook>;
