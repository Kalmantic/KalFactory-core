// Factory Medic: facts it reads, records it keeps. Design: design/factory-medic.md.

/** A run as the Factory's sidebar summary lists it. */
export interface RunRef {
  factoryId: string;
  cwd: string;
  workspaceId: string | null;
  name: string;
  status: string;
  /** When the run last did anything. */
  lastActivityAt: string | null;
  /** An authorized active run may recover after overnight inactivity. */
  runUntilComplete?: boolean;
}

/** One station, as `factory.run.health` reports it (R8). */
export interface StationHealth {
  id: string;
  role: string;
  label: string;
  status: string;
  agentId: string | null;
  agentActivity: string | null;
  /** "pausing" or "paused" when the station is paused; null otherwise. */
  controlState: string | null;
  /** Who paused it: "you", "medic", or "interrupted" for a turn cut off with no pause asked. */
  pausedBy?: "you" | "medic" | "interrupted" | null;
  /** Why a pause did not land; a stuck pause is a failure Medic may heal. */
  pauseError?: string | null;
  generation: number | null;
  provider: string | null;
  /** When the station's current span started. */
  startedAt: string | null;
  remainingMinutes: number | null;
  spentMinutes?: number | null;
  /** Stations this one waits on. */
  dependsOn?: string[];
}

/** One run's facts, as `factory.run.health` reports them (R8, R28). */
export interface RunHealth {
  factoryId: string;
  /** The workspace the run is bound to, when the summary row did not say. */
  workspaceId?: string | null;
  revision: number;
  activityRevision: number;
  /**
   * The progress revision a Retry must name: the saved checkpoint's, which can differ from
   * `activityRevision` once the run has stopped. Absent on a Factory that does not report it.
   */
  retryActivityRevision?: number | null;
  status: string;
  engineAttached: boolean;
  decision: { id: string; optionIds: string[] } | null;
  /** The failed station and its structured failure, when the Factory recorded one. */
  failure: {
    stationId: string | null;
    role: string | null;
    code: string | null;
    message: string;
  } | null;
  stations: StationHealth[];
  /** Ready provider options for a station switch, in the host's order. */
  providerOptions: string[];
  mode?: string;
  /** When the run's first station started. */
  startedAt?: string | null;
  /** The Floor's rough remaining-work estimate, in minutes. */
  estimateMinutes?: number | null;
  /** When you last pressed Heal on the run's Floor. */
  healRequestedAt?: string | null;
  observedAt: string;
}

export type HealKind =
  | "recover"
  | "resume_station"
  | "resume"
  | "restart_station"
  | "steer"
  | "switch_provider"
  | "retry"
  | "reload_factory_plugin";

export type AskTarget = "run" | "decision" | "provider_setup" | "factory_settings";

export type RunHealthState = "healthy" | "healing" | "needs_you" | "paused" | "left_alone";

export interface MedicConfig {
  enabled: boolean;
  /** Runs Medic leaves alone (R26). */
  leaveAlone: string[];
  /**
   * The model Medic may use when it reasons about a failure: "auto" takes the first ready,
   * signed-in provider in the host's order, never a fixed one. The watch loop never calls a
   * model (R3); this is for the off-loop steps (R22).
   */
  model: string;
  /**
   * How long a problem must last before Medic heals it on its own, in seconds (30 to 360, 60 by default), or 0
   * for auto heal off: Medic then heals only when you press Heal. Rules that act at once still do.
   */
  healAfterSeconds: number;
}

export interface LedgerEntry {
  at: string;
  kind: "outage" | "recovered" | "diagnosis" | "heal" | "outcome" | "ask" | "note";
  factoryId?: string;
  run?: string;
  rule?: string;
  stationId?: string;
  evidence?: Record<string, unknown>;
  action?: HealKind;
  outcome?: "healed" | "no_progress" | "failed" | "skipped";
  line: string;
}

export interface RunStateRow {
  factoryId: string;
  name: string;
  cwd: string;
  workspaceId: string | null;
  state: RunHealthState;
  line: string | null;
  history: { at: string; line: string }[];
}

/** One provider as Medic reaches it through its own CLI, without the daemon. */
export interface DirectProviderFacts {
  provider: string;
  label: string;
  enabled: boolean;
  /** The provider's CLI answered. */
  installed: boolean;
  /** What the CLI says about its own sign-in; null when it does not say. */
  auth: "authenticated" | "unauthenticated" | "unknown" | null;
  models: { id: string; isDefault: boolean }[];
  modes: { id: string; label: string }[];
  error: string | null;
}

/** What Settings shows for one provider Medic can reach without the daemon. */
export interface DirectReach {
  provider: string;
  label: string;
  installed: boolean;
  signedIn: boolean | null;
  /** The mode the healer would run in; null when the provider has no mode that cannot change files. */
  readOnlyMode: string | null;
  /** That mode's name as the provider shows it. */
  readOnlyModeLabel?: string | null;
  /** Why the provider is not ready when its CLI is installed and signed in. */
  problem?: "unanswered" | "no_models" | null;
  /** Medic can run the healer through this provider with the daemon down. */
  ready: boolean;
}

export interface MedicState {
  schemaVersion: 1;
  updatedAt: string;
  medic: {
    pid: number;
    startedAt: string;
    enabled: boolean;
    /** Your choice: "auto" or a provider/model ref. */
    model: string;
    /** The model Medic would reason with now; null when no provider is ready. */
    modelInUse: string | null;
    daemon: "up" | "down";
    factory: "up" | "down" | "unknown";
    /** Providers Medic reaches through their own CLIs, in the host's order; absent until checked. */
    direct?: DirectReach[];
    directCheckedAt?: string | null;
  };
  runs: RunStateRow[];
}
