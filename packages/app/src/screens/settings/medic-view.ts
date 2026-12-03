// Settings → Factory → Medic reads Factory Medic's own files through the desktop app, so it still
// shows what broke while the daemon is down (design/factory-medic.md R4b).

export type MedicRunState = "healthy" | "healing" | "needs_you" | "paused" | "left_alone";

export interface MedicRunView {
  factoryId: string;
  name: string;
  state: MedicRunState;
  line: string | null;
  leftAlone: boolean;
}

/** A provider Medic reaches through its own CLI, so it can look at a run with the daemon down. */
export interface MedicDirectProvider {
  provider: string;
  label: string;
  installed: boolean;
  signedIn: boolean | null;
  readOnlyMode: string | null;
  readOnlyModeLabel: string | null;
  /** Why an installed, signed-in provider is still not ready. */
  problem: "unanswered" | "no_models" | null;
  ready: boolean;
}

export interface MedicView {
  enabled: boolean;
  /** "auto", or a provider/model ref. */
  model: string;
  /** Seconds before Medic heals on its own; 0 is auto heal off. */
  healAfterSeconds: number;
  /** Medic checked in recently; a stale heartbeat means the process is not running. */
  running: boolean;
  checkedAt: string | null;
  /** Null until Medic has checked; older Medic builds never write it. */
  direct: MedicDirectProvider[] | null;
  runs: MedicRunView[];
}

const ALIVE_MS = 2 * 60_000;
const STATES = new Set<MedicRunState>(["healthy", "healing", "needs_you", "paused", "left_alone"]);

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

export function parseMedicView(raw: unknown, now: number): MedicView {
  const input = record(raw);
  const config = record(input.config);
  const state = record(input.state);
  const heartbeat = record(input.heartbeat);
  const leaveAlone = new Set(
    Array.isArray(config.leaveAlone)
      ? config.leaveAlone.filter((id): id is string => typeof id === "string")
      : [],
  );
  const beat = typeof heartbeat.at === "string" ? Date.parse(heartbeat.at) : Number.NaN;
  const runs = Array.isArray(state.runs) ? state.runs.map(record) : [];
  const medic = record(state.medic);
  return {
    enabled: config.enabled !== false,
    model: typeof config.model === "string" && config.model ? config.model : "auto",
    healAfterSeconds: typeof config.healAfterSeconds === "number" ? config.healAfterSeconds : 60,
    running: Number.isFinite(beat) && now - beat < ALIVE_MS,
    checkedAt: typeof state.updatedAt === "string" ? state.updatedAt : null,
    direct: Array.isArray(medic.direct) ? medic.direct.map(record).flatMap(directProvider) : null,
    runs: runs
      .filter((run) => typeof run.factoryId === "string" && typeof run.name === "string")
      .map((run) => {
        const factoryId = run.factoryId as string;
        const reported = run.state as MedicRunState;
        return {
          factoryId,
          name: run.name as string,
          state: STATES.has(reported) ? reported : "healthy",
          line: typeof run.line === "string" ? run.line : null,
          leftAlone: leaveAlone.has(factoryId),
        };
      }),
  };
}

/** "pi/minimax/MiniMax-M3.1-Flash" → provider "pi", model "minimax/MiniMax-M3.1-Flash". */
export function splitModelRef(ref: string): { providerId: string; modelId: string } | null {
  const slash = ref.indexOf("/");
  if (ref === "auto" || slash <= 0 || slash === ref.length - 1) return null;
  return { providerId: ref.slice(0, slash), modelId: ref.slice(slash + 1) };
}

function directProvider(entry: Record<string, unknown>): MedicDirectProvider[] {
  if (typeof entry.provider !== "string") return [];
  return [
    {
      provider: entry.provider,
      label: typeof entry.label === "string" && entry.label ? entry.label : entry.provider,
      installed: entry.installed === true,
      signedIn: typeof entry.signedIn === "boolean" ? entry.signedIn : null,
      readOnlyMode: typeof entry.readOnlyMode === "string" ? entry.readOnlyMode : null,
      readOnlyModeLabel:
        typeof entry.readOnlyModeLabel === "string" ? entry.readOnlyModeLabel : null,
      problem:
        entry.problem === "unanswered" || entry.problem === "no_models" ? entry.problem : null,
      ready: entry.ready === true,
    },
  ];
}
