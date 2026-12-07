import { diagnose, MEDIC_RULES, YOURS, type Diagnosis, type MedicRule } from "./rules.js";
import type { EstimateBook } from "./estimates.js";
import {
  consultHealer,
  isDirectHealer,
  type DirectPorts,
  type HealerOutcome,
  type HealerPorts,
  type HealerVerdict,
} from "./healer.js";
import {
  directReach,
  directReadiness,
  resolveHealerModel,
  type HealerModel,
  type ProviderReadiness,
} from "./model.js";
import { diskIsLow, gigabytes, memoryIsShort, type MachineFacts } from "./resources.js";
import type { MedicStore } from "./store.js";
import type {
  AskTarget,
  DirectProviderFacts,
  HealKind,
  LedgerEntry,
  MedicState,
  RunHealth,
  RunHealthState,
  RunRef,
  RunStateRow,
  StationHealth,
} from "./types.js";

// One Medic check (design/factory-medic.md §14). Ports are the only way out: Medic reaches the
// daemon as a client and never loads into it (R5).

export interface ActionResult {
  ok: boolean;
  code: string | null;
  message: string | null;
}

export type StationCommand =
  | {
      kind: "pause" | "resume";
      stationId: string;
      expectedGeneration: number;
      expectedActivityRevision: number;
    }
  | {
      kind: "steer";
      stationId: string;
      expectedGeneration: number;
      expectedActivityRevision: number;
      text: string;
    }
  | {
      kind: "switch_provider";
      stationId: string;
      expectedGeneration: number;
      expectedActivityRevision: number;
      provider: string;
    };

export interface MedicPorts extends HealerPorts {
  daemonAnswers(): Promise<boolean>;
  /** Finished Factory runs the Factory's storage scan would remove; null when unknown. */
  storageSuggestions(): Promise<{ count: number; bytes: number } | null>;
  /** Every run on the host; null when the Factory plugin does not answer. */
  listRuns(): Promise<RunRef[] | null>;
  health(run: RunRef): Promise<RunHealth | null>;
  /** The host's view of the Factory plugin process. */
  factoryPlugin(): Promise<"running" | "stopped" | "missing">;
  reloadFactoryPlugin(): Promise<void>;
  /**
   * A run command. Retry (`accept_plan` on a stopped run) must also name the progress revision
   * it saw, or the Factory refuses it.
   */
  command(
    run: RunRef,
    kind: "resume" | "accept_plan" | "recover",
    expectedRevision: number,
    expectedActivityRevision?: number,
  ): Promise<ActionResult>;
  stationControl(run: RunRef, command: StationCommand): Promise<ActionResult>;
  /** The host's providers, in its order, for choosing Medic's model; null when unknown. */
  providers(): Promise<ProviderReadiness[] | null>;
  /** R29: tell the Factory Medic acted, so the Floor shows it and the two never double up. */
  record(
    run: RunRef,
    entry: {
      id: string;
      at: string;
      line: string;
      state: "healing" | "healed" | "needs_you";
      detail?: MedicDetail;
    },
  ): Promise<void>;
}

/** What Medic saw and did, kept with the run for its diagnostics export. */
export interface MedicDetail {
  rule: string;
  kind: string;
  says: string;
  evidence?: Record<string, unknown>;
  action?: string;
  outcome?: string;
  tried?: string[];
  symptomForMs?: number;
  recoveryMs?: number;
}

export interface MedicAsk {
  /** An ask waits on you; an action only tells you what Medic did. */
  kind: "ask" | "action";
  title: string;
  body: string;
  factoryId: string;
  cwd: string;
  workspaceId: string | null;
  target: AskTarget;
  /** The healer chat behind this notice; clicking opens it. */
  agentId?: string;
}

export interface MedicDeps {
  ports: MedicPorts;
  store: Pick<MedicStore, "readConfig" | "append" | "writeState" | "writeHeartbeat">;
  notify: (ask: MedicAsk) => void;
  rules?: readonly MedicRule[];
  now?: () => number;
  pid?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Ledger lines from earlier Medic processes, newest last, to seed each run's history. */
  history?: readonly LedgerEntry[];
  /** Estimated against actual time per run; optional so a check never depends on it. */
  estimates?: Pick<EstimateBook, "observe" | "healed" | "finish" | "tracks">;
  /** Disk and memory under the runs; optional so tests and odd machines skip it. */
  machine?: () => Promise<MachineFacts>;
  /**
   * When you last pressed Heal on a run, read from the run's own files. Medic runs beside the
   * project, so an old run it otherwise leaves alone still answers the button at once.
   */
  readHealRequest?: (run: RunRef) => Promise<string | null>;
  /**
   * When the run's engine last wrote its checkpoint, in ms; null when there is none. This is
   * how the Factory itself tells a working run from a left one, and summaries may not say.
   */
  lastWorkedAt?: (run: RunRef) => Promise<number | null>;
  /**
   * Providers through their own CLIs, without the daemon. While the daemon does not answer, the
   * healer runs here; optional so tests and builds without it keep the daemon path only.
   */
  direct?: DirectPorts;
  /** The end of the daemon's log, for a healer looking at an outage. */
  daemonLog?: () => Promise<string[]>;
}

const MINUTE = 60_000;
/** A symptom that outlives a heal by this long means the heal did not help. */
export const SETTLE_MS = 2 * MINUTE;
/** A heal counts only if the run moves within this window (R15). */
export const PROGRESS_WINDOW_MS = 10 * MINUTE;
const RUN_HEALS_PER_HOUR = 5;
const FACTORY_SILENT_RELOAD_MS = 2 * MINUTE;
const FACTORY_RELOAD_SPACING_MS = 10 * MINUTE;
const FACTORY_DOWN_ASK_MS = 10 * MINUTE;
const HISTORY_LINES = 5;
const MODEL_CHECK_MS = 5 * MINUTE;
const LIVE_STATUSES = new Set(["running", "needs_attention", "waiting_for_provider"]);
const FINISHED_STATUSES = new Set([
  "verified",
  "verified_with_gaps",
  "delivered_single_path",
  "failed",
  "archived",
]);
/** A run idle this long was left, not broken: the Factory only re-attaches newer runs too. */
const DORMANT_MS = 24 * 60 * MINUTE;
const HEALER_CONSULTS_PER_HOUR = 3;
const MACHINE_CHECK_MS = 5 * MINUTE;
/** How often Medic checks the providers it can reach without the daemon. */
const DIRECT_CHECK_UP_MS = 30 * MINUTE;
const DIRECT_CHECK_DOWN_MS = 10 * MINUTE;
/** The desktop watchdog restarts a dead daemon first; the healer looks after this long. */
const OUTAGE_HEALER_MS = 2 * MINUTE;
const OUTAGE_ASK_MS = 10 * MINUTE;
/** No provider survey holds Medic longer than this. */
const SURVEY_DEADLINE_MS = 90_000;

function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${String(ms)} ms`)), ms);
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}
const DISK_ASK_SPACING_MS = 6 * 60 * MINUTE;
const MEMORY_ASK_SPACING_MS = 60 * MINUTE;
/**
 * Refusals that mean the run moved under Medic or the Factory was mid-write. The heal never ran,
 * so it is tried again on fresh facts instead of counting as a heal that did not help.
 */
const RACED =
  /^(stale_|station_command_conflict$|factory_transaction_busy$|start_in_progress$|partial_work_checkpoint_pending$)/;
const RACE_RETRIES = 3;
/** A failure back this soon after its heal is the same failure. */
const RECUR_MS = 30 * MINUTE;
const STEER_TEXT =
  "You stopped before finishing this station. Continue the task from where you are, then report done with your evidence.";

interface Pending {
  key: string;
  rule: MedicRule;
  evidence: Record<string, unknown>;
  stationId: string | null;
  heal: HealKind;
  at: number;
  activityRevision: number;
  revision: number;
  stationStates: string;
}

interface StationBase {
  stationId: string;
  expectedGeneration: number;
  expectedActivityRevision: number;
}

function stationStates(health: RunHealth): string {
  return health.stations.map((station) => `${station.id}:${station.status}`).join(",");
}

function changedSince(before: RunHealth, after: RunHealth): boolean {
  return (
    after.activityRevision > before.activityRevision ||
    after.revision > before.revision ||
    stationStates(after) !== stationStates(before)
  );
}

/** What Medic will do once the daemon answers, for a heal chosen while it was down. */
function plannedLine(kind: HealKind, health: RunHealth, stationId: string | null): string {
  const station =
    health.stations.find((candidate) => candidate.id === stationId)?.label ?? "the station";
  switch (kind) {
    case "recover":
      return "run the Factory's Recover";
    case "resume_station":
      return `resume ${station}`;
    case "resume":
      return "resume the run";
    case "retry":
      return `retry ${station}`;
    case "steer":
      return `nudge ${station}`;
    case "restart_station":
      return `restart ${station}`;
    case "switch_provider":
      return `move ${station} to another provider`;
    case "reload_factory_plugin":
      return "restart the Factory plugin";
  }
}

function moved(pending: Pending, health: RunHealth): boolean {
  return (
    health.activityRevision > pending.activityRevision ||
    health.revision > pending.revision ||
    stationStates(health) !== pending.stationStates
  );
}

function symptomKey(factoryId: string, diagnosis: Diagnosis): string {
  return `${factoryId}|${diagnosis.rule.id}|${diagnosis.stationId ?? ""}`;
}

export function createMedic(deps: MedicDeps) {
  const now = deps.now ?? Date.now;
  const rules = deps.rules ?? MEDIC_RULES;
  const pid = deps.pid ?? process.pid;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const startedAt = new Date(now()).toISOString();

  const firstSeen = new Map<string, number>();
  const tries = new Map<string, number>();
  /** Symptoms whose diagnosis is in the ledger; cleared with the symptom. */
  const diagnosed = new Set<string>();
  /**
   * Symptoms Medic healed lately, with the step it had reached. The same failure back within
   * RECUR_MS was not healed: the heal only bought one more attempt. Its ladder then goes on to
   * the next step, and the healer, instead of trying the same heal again.
   */
  const recentlyHealed = new Map<string, { at: number; tries: number }>();
  /**
   * Stations you pinned to their provider, by "factoryId|stationId", or by run when an older
   * ledger line did not name the station. Moving one is yours to decide: Medic skips the switch
   * instead of asking the Factory again, also after it restarts.
   */
  const pinnedByYou = new Set<string>();
  const PINNED = "station_pinned_by_you";
  /** Heals the Factory refused, by symptom and heal, with its code: they never ran. */
  const refusals = new Map<string, string>();
  const races = new Map<string, number>();
  const runHeals = new Map<string, number[]>();
  const pending = new Map<string, Pending>();
  const asked = new Set<string>();
  const triedProviders = new Map<string, Set<string>>();
  const history = new Map<string, { at: string; line: string }[]>();
  const lastRows = new Map<string, RunStateRow>();
  const lastMoved = new Map<string, { signature: string; since: number }>();
  const handledRequests = new Map<string, string>();
  /** Healer consultations: in flight, then their outcome until the next check applies it. */
  const thinking = new Map<
    string,
    {
      key: string | null;
      requested: boolean;
      outcome: HealerOutcome | null;
      done: boolean;
      /** The facts the healer saw; set when it looked while the daemon was down. */
      outage: RunHealth | null;
    }
  >();
  /** Each watched run's last facts, for a healer that looks while the daemon is down. */
  const lastHealth = new Map<string, { run: RunRef; health: RunHealth }>();
  /** Heals the healer chose while the daemon was down, taken once it answers. */
  const deferred = new Map<
    string,
    { outcome: HealerOutcome; health: RunHealth; key: string | null }
  >();
  /** What the healer found behind a heal that did not help, for the ask that follows. */
  const healerFindings = new Map<
    string,
    { key: string; cause: string; message: string; agentId: string; action: string }
  >();
  const consults = new Map<string, number[]>();
  /** Symptoms the healer already reasoned about; one consultation each until they clear. */
  const consulted = new Set<string>();
  const recentLedger = new Map<string, LedgerEntry[]>();
  let healerModel: HealerModel | null = null;
  let providersSeen: readonly ProviderReadiness[] | null = null;
  let machineCheckedAt: number | null = null;
  let diskAskedAt: number | null = null;
  let memoryAskedAt: number | null = null;
  let daemonDown = false;
  let daemonDownSince: number | null = null;
  let outageAsked = false;
  let directFacts: DirectProviderFacts[] | null = null;
  let directCheckedAt: number | null = null;
  let directModel: HealerModel | null = null;
  let surveying = false;
  let outageProbed = false;
  const startedAtMs = now();
  let model = "auto";
  let healAfterMs = 60_000;
  let modelInUse: string | null = null;
  let modelCheckedAt: number | null = null;
  let modelAsked = false;
  let factoryDownSince: number | null = null;
  let factoryReloadedAt: number | null = null;
  let factoryAsked = false;
  let running = false;

  for (const entry of deps.history ?? []) {
    if (!entry.factoryId) continue;
    if (entry.action === "switch_provider" && entry.evidence?.code === PINNED) {
      pinnedByYou.add(entry.stationId ? `${entry.factoryId}|${entry.stationId}` : entry.factoryId);
    }
    if (entry.kind !== "diagnosis") remember(entry.factoryId, entry.at, entry.line);
    const lines = recentLedger.get(entry.factoryId) ?? [];
    recentLedger.set(entry.factoryId, [...lines, entry].slice(-20));
  }

  function remember(factoryId: string, at: string, line: string) {
    const lines = history.get(factoryId) ?? [];
    lines.push({ at, line });
    history.set(factoryId, lines.slice(-HISTORY_LINES));
  }

  async function log(entry: Omit<LedgerEntry, "at">): Promise<void> {
    const at = new Date(now()).toISOString();
    if (entry.factoryId) {
      const lines = recentLedger.get(entry.factoryId) ?? [];
      recentLedger.set(entry.factoryId, [...lines, { at, ...entry }].slice(-20));
    }
    if (entry.factoryId && entry.kind !== "diagnosis") remember(entry.factoryId, at, entry.line);
    await deps.store.append({ at, ...entry });
  }

  function healsThisHour(factoryId: string, at: number): number {
    const recent = (runHeals.get(factoryId) ?? []).filter((time) => at - time < 60 * MINUTE);
    runHeals.set(factoryId, recent);
    return recent.length;
  }

  function stationLabel(health: RunHealth, stationId: string | null): string {
    if (!stationId) return "the station";
    return health.stations.find((station) => station.id === stationId)?.label ?? "the station";
  }

  function actionLine(
    kind: HealKind,
    health: RunHealth,
    stationId: string | null,
    provider?: string,
  ): string {
    const station = stationLabel(health, stationId);
    switch (kind) {
      case "recover":
        return "ran the Factory's Recover";
      case "resume_station":
        return `resumed ${station}`;
      case "resume":
        return "resumed the run";
      case "retry":
        return `retried ${station}`;
      case "steer":
        return `nudged ${station}`;
      case "restart_station":
        return `restarted ${station}`;
      case "switch_provider":
        return `moved ${station} to ${provider ?? "another provider"}`;
      case "reload_factory_plugin":
        return "restarted the Factory plugin";
    }
  }

  async function report(
    run: RunRef,
    at: number,
    line: string,
    state: "healing" | "healed" | "needs_you",
    detail?: MedicDetail,
  ): Promise<void> {
    await deps.ports
      .record(run, {
        id: `medic_${String(at)}`,
        at: new Date(at).toISOString(),
        line,
        state,
        ...(detail ? { detail } : {}),
      })
      .catch(() => {});
  }

  function detailOf(
    rule: MedicRule,
    rest: Omit<MedicDetail, "rule" | "kind" | "says">,
  ): MedicDetail {
    return { rule: rule.id, kind: rule.kind, says: rule.says, ...rest };
  }

  async function switchProvider(
    run: RunRef,
    station: StationHealth,
    base: StationBase,
    options: readonly string[],
  ): Promise<ActionResult & { provider?: string }> {
    const key = `${run.factoryId}|${station.id}`;
    const tried = triedProviders.get(key) ?? new Set<string>();
    if (station.provider) tried.add(station.provider);
    const provider = options.find((option) => !tried.has(option));
    if (!provider) return { ok: false, code: "no_other_provider", message: null };
    tried.add(provider);
    triedProviders.set(key, tried);
    const result = await deps.ports.stationControl(run, {
      kind: "switch_provider",
      ...base,
      provider,
    });
    return { ...result, provider };
  }

  async function restartStation(run: RunRef, base: StationBase): Promise<ActionResult> {
    const paused = await deps.ports.stationControl(run, { kind: "pause", ...base });
    if (!paused.ok) return paused;
    // Resume once the pause has landed, against the station's next generation.
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await sleep(1_000);
      const after = await deps.ports.health(run);
      const next = after?.stations.find((candidate) => candidate.id === base.stationId);
      if (after && next?.controlState === "paused") {
        return deps.ports.stationControl(run, {
          kind: "resume",
          stationId: next.id,
          expectedGeneration: next.generation ?? base.expectedGeneration,
          expectedActivityRevision: after.activityRevision,
        });
      }
    }
    return { ok: false, code: "pause_did_not_land", message: null };
  }

  async function heal(
    kind: HealKind,
    run: RunRef,
    health: RunHealth,
    stationId: string | null,
    steerText?: string,
  ): Promise<ActionResult & { provider?: string }> {
    if (kind === "resume") return deps.ports.command(run, "resume", health.revision);
    if (kind === "recover") return deps.ports.command(run, "recover", health.revision);
    if (kind === "retry") {
      return deps.ports.command(
        run,
        "accept_plan",
        health.revision,
        health.retryActivityRevision ?? health.activityRevision,
      );
    }
    if (kind === "reload_factory_plugin") {
      await deps.ports.reloadFactoryPlugin();
      return { ok: true, code: null, message: null };
    }
    const station = health.stations.find((candidate) => candidate.id === stationId);
    if (!station) return { ok: false, code: "station_unknown", message: null };
    const base: StationBase = {
      stationId: station.id,
      expectedGeneration: station.generation ?? 0,
      expectedActivityRevision: health.activityRevision,
    };
    if (kind === "steer") {
      return deps.ports.stationControl(run, {
        kind: "steer",
        ...base,
        text: steerText ?? STEER_TEXT,
      });
    }
    if (kind === "resume_station")
      return deps.ports.stationControl(run, { kind: "resume", ...base });
    if (kind === "switch_provider") {
      return switchProvider(run, station, base, health.providerOptions);
    }
    return restartStation(run, base);
  }

  async function ask(
    run: RunRef,
    rule: MedicRule,
    key: string,
    decisionId: string | null,
    triedLines: string[],
    healer?: { message: string; agentId?: string },
  ): Promise<string> {
    const tried = triedLines.length > 0 ? ` Medic tried: ${triedLines.join(", ")}.` : "";
    const body = healer ? healer.message : `${rule.says}${tried} ${rule.ask.choice}`;
    const line = `Needs you: ${body}`;
    const askKey = `${key}|${decisionId ?? ""}`;
    if (asked.has(askKey)) return line;
    asked.add(askKey);
    await log({ kind: "ask", factoryId: run.factoryId, run: run.name, rule: rule.id, line });
    await report(
      run,
      now(),
      line,
      "needs_you",
      detailOf(rule, { outcome: "asked", ...(triedLines.length > 0 ? { tried: triedLines } : {}) }),
    );
    deps.notify({
      kind: "ask",
      title: `${run.name} needs you`,
      body,
      factoryId: run.factoryId,
      cwd: run.cwd,
      workspaceId: run.workspaceId,
      target: rule.ask.target,
      ...chatOf(healer?.agentId),
    });
    return line;
  }

  /**
   * The run's own models for the healer to reason with, the troubled station's last: its provider
   * may be the thing that is failing.
   */
  function runBindings(health: RunHealth, stationId: string | null): string[] {
    const troubled = stationId ?? health.failure?.stationId ?? null;
    const bound = health.stations.filter((station) => station.provider);
    const ordered = [
      ...bound.filter((station) => station.id !== troubled),
      ...bound.filter((station) => station.id === troubled),
    ];
    return [...new Set(ordered.map((station) => station.provider!))];
  }

  /** The healer's model for this run: through the daemon, or the provider's own CLI in an outage. */
  function healerModelFor(
    health: RunHealth,
    diagnosis: Diagnosis | null,
    outage: boolean,
  ): HealerModel | null {
    const stationId = diagnosis?.stationId ?? health.failure?.stationId ?? null;
    const bindings = runBindings(health, stationId);
    // A run stuck on its provider cannot be diagnosed through that provider.
    const troubled = health.stations.find((station) => station.id === stationId)?.provider;
    const avoid =
      diagnosis?.rule.ask.target === "provider_setup" && troubled
        ? troubled.slice(0, Math.max(0, troubled.indexOf("/"))) || null
        : null;
    if (outage) {
      return directFacts
        ? resolveHealerModel(model, directReadiness(directFacts), bindings, avoid)
        : directModel;
    }
    return providersSeen ? resolveHealerModel(model, providersSeen, bindings, avoid) : healerModel;
  }

  function isPinnedByYou(factoryId: string, stationId: string | null): boolean {
    return pinnedByYou.has(`${factoryId}|${stationId ?? ""}`) || pinnedByYou.has(factoryId);
  }

  /** What Medic did for this symptom so far; a heal the Factory refused is said to be refused. */
  function triedSoFar(
    key: string,
    rule: MedicRule,
    used: number,
    health: RunHealth,
    stationId: string | null,
  ): string[] {
    return rule.heals.slice(0, used).map((kind) => {
      const code = refusals.get(`${key}|${kind}`);
      if (code === PINNED)
        return `left ${stationLabel(health, stationId)} on the provider you pinned`;
      return code
        ? `could not ${plannedLine(kind, health, stationId)} (refused: ${code})`
        : actionLine(kind, health, stationId);
    });
  }

  /** The symptom is over: its ladder, refusals and asks start fresh if it ever comes back. */
  function forget(matches: (key: string) => boolean): void {
    for (const store of [tries, refusals, races, firstSeen]) {
      for (const key of store.keys()) if (matches(key)) store.delete(key);
    }
    for (const key of asked) if (matches(key)) asked.delete(key);
    for (const key of consulted) if (matches(key)) consulted.delete(key);
    for (const key of diagnosed) if (matches(key)) diagnosed.delete(key);
  }

  const ofRun = (factoryId: string) => (key: string) => key.startsWith(`${factoryId}|`);
  /** The symptom's own key and the keys built on it; never a station whose id it prefixes. */
  const ofSymptom = (symptom: string) => (key: string) =>
    key === symptom || key.startsWith(`${symptom}|`);

  /** A healer's chat to open from a notice; one reached without the daemon has none. */
  function chatOf(agentId: string | undefined): { agentId?: string } {
    return agentId && !isDirectHealer(agentId) ? { agentId } : {};
  }

  /**
   * Starts the healer chat for a run Medic's rules cannot fix, in the background, within budget.
   * Returns false when there is no read-only model or the budget is spent; the caller asks you.
   */
  function startHealer(
    run: RunRef,
    health: RunHealth,
    diagnosis: Diagnosis | null,
    key: string | null,
    tried: string[],
    requested: boolean,
    outage?: { downSince: string; logTail: string[] },
  ): boolean {
    // With the daemon down the healer runs through the provider's own CLI.
    const chosenModel = healerModelFor(health, diagnosis, Boolean(outage));
    const ports: HealerPorts | undefined = outage ? deps.direct : deps.ports;
    if (!chosenModel || !ports || thinking.has(run.factoryId)) return thinking.has(run.factoryId);
    if (health.decision && YOURS.includes(health.decision.id)) return false;
    const consultKey = key ?? `${run.factoryId}|request|${String(health.healRequestedAt)}`;
    if (consulted.has(consultKey) && !requested) return false;
    consulted.add(consultKey);
    const at = now();
    const recent = (consults.get(run.factoryId) ?? []).filter((time) => at - time < 60 * MINUTE);
    if (recent.length >= HEALER_CONSULTS_PER_HOUR) return false;
    consults.set(run.factoryId, [...recent, at]);
    const entry = {
      key,
      requested,
      outcome: null as HealerOutcome | null,
      done: false,
      outage: outage ? health : null,
    };
    thinking.set(run.factoryId, entry);
    void log({
      kind: "note",
      factoryId: run.factoryId,
      run: run.name,
      line: outage
        ? `The daemon is down. Medic asked the healer (${chosenModel.provider}/${chosenModel.model}) to look at the run through the provider's own CLI.`
        : `Medic asked the healer (${chosenModel.provider}/${chosenModel.model}) to look at the run.`,
    });
    const chosen = chosenModel;
    void (async () => {
      try {
        entry.outcome = await consultHealer(ports, run, chosen, {
          run,
          health,
          symptom: diagnosis
            ? { rule: diagnosis.rule.id, kind: diagnosis.rule.kind, says: diagnosis.rule.says }
            : null,
          tried,
          ledger: recentLedger.get(run.factoryId) ?? [],
          requested,
          daemon: outage ?? null,
        });
      } catch (error) {
        entry.outcome = {
          agentId: "",
          model: "",
          verdict: null,
          problem: error instanceof Error ? error.message : String(error),
        };
      } finally {
        entry.done = true;
      }
    })();
    return true;
  }

  function healerRule(verdict: HealerVerdict): MedicRule {
    return {
      id: "healer",
      kind: "healer verdict",
      says: verdict.cause,
      match: {},
      holdsForMs: 0,
      heals: [],
      ask: { target: "run", choice: verdict.userMessage },
    };
  }

  const HEALER_HEALS = new Set<HealKind>([
    "retry",
    "recover",
    "resume",
    "restart_station",
    "switch_provider",
    "steer",
  ]);

  async function healerCouldNotDecide(
    run: RunRef,
    health: RunHealth,
    outcome: HealerOutcome,
    askKey: string,
  ): Promise<{ state: RunHealthState; line: string }> {
    const cause = `The healer could not decide (${outcome.problem ?? "no answer"}).`;
    await log({ kind: "note", factoryId: run.factoryId, run: run.name, line: cause });
    const rule = healerRule({
      cause,
      action: "ask",
      stationId: null,
      steerText: null,
      userMessage: "Open the run to see what it needs.",
      confidence: "low",
    });
    const line = await ask(run, rule, askKey, health.decision?.id ?? null, []);
    return { state: "needs_you", line };
  }

  /**
   * A model can misread a healthy run. A station action is taken only on a station that is
   * working, failed or stuck pausing; a queued station has no agent yet and is fine.
   */
  function holdBackHealer(
    kind: HealKind,
    health: RunHealth,
    stationId: string | null,
  ): string | null {
    if (kind !== "restart_station" && kind !== "steer" && kind !== "switch_provider") return null;
    const station = health.stations.find((candidate) => candidate.id === stationId);
    if (!station) return "it named no station Medic knows.";
    const actionable =
      station.status === "started" ||
      station.status === "failed" ||
      (station.controlState === "pausing" && Boolean(station.pauseError));
    return actionable ? null : `${station.label} has not started, so there is nothing to restart.`;
  }

  /** Acts on a healer verdict: one of Medic's heals, or an ask carrying the healer's words. */
  async function applyHealer(
    run: RunRef,
    health: RunHealth,
    outcome: HealerOutcome,
    key: string | null,
    at: number,
  ): Promise<{ state: RunHealthState; line: string }> {
    const verdict = outcome.verdict;
    const askKey = key ?? `${run.factoryId}|healer|`;
    if (!verdict) return healerCouldNotDecide(run, health, outcome, askKey);
    const rule = healerRule(verdict);
    const evidence = {
      model: outcome.model,
      agentId: outcome.agentId,
      confidence: verdict.confidence,
    };
    if (verdict.action === "none") {
      const line = `The healer found nothing to fix: ${verdict.userMessage}`;
      await log({
        kind: "note",
        factoryId: run.factoryId,
        run: run.name,
        rule: "healer",
        evidence,
        line,
      });
      await report(run, at, line, "healed", detailOf(rule, { evidence, outcome: "nothing_wrong" }));
      return { state: "healthy", line };
    }
    const kind = verdict.action as HealKind;
    if (verdict.action === "ask" || !HEALER_HEALS.has(kind)) {
      const line = await ask(run, rule, askKey, health.decision?.id ?? null, [], {
        message: verdict.userMessage,
        agentId: outcome.agentId,
      });
      return { state: "needs_you", line };
    }
    const stationId = verdict.stationId ?? health.failure?.stationId ?? null;
    const held = holdBackHealer(kind, health, stationId);
    if (held) {
      const line = `Medic held back the healer's ${verdict.action}: ${held}`;
      await log({
        kind: "note",
        factoryId: run.factoryId,
        run: run.name,
        rule: "healer",
        evidence,
        line,
      });
      return { state: "healthy", line };
    }
    const result = await heal(kind, run, health, stationId, verdict.steerText ?? undefined).catch(
      (error: unknown): ActionResult => ({
        ok: false,
        code: "medic_action_failed",
        message: error instanceof Error ? error.message : String(error),
      }),
    );
    const action = actionLine(
      kind,
      health,
      stationId,
      "provider" in result ? result.provider : undefined,
    );
    if (!result.ok) {
      const line = await ask(
        run,
        rule,
        askKey,
        health.decision?.id ?? null,
        [`${action} (refused: ${result.code ?? "unknown"})`],
        {
          message: `${verdict.userMessage} Medic could not do it: ${result.code ?? "refused"}.`,
          agentId: outcome.agentId,
        },
      );
      return { state: "needs_you", line };
    }
    pending.set(run.factoryId, {
      key: askKey,
      rule,
      evidence,
      stationId,
      heal: kind,
      at,
      activityRevision: health.activityRevision,
      revision: health.revision,
      stationStates: stationStates(health),
    });
    await log({
      kind: "heal",
      factoryId: run.factoryId,
      run: run.name,
      rule: "healer",
      action: kind,
      evidence,
      line: `The healer found: ${verdict.cause} Medic ${action}.`,
    });
    await report(
      run,
      at,
      `Medic ${action} (the healer's call)`,
      "healing",
      detailOf(rule, { evidence, action: kind, outcome: "acting" }),
    );
    await deps.estimates?.healed(run.factoryId).catch(() => {});
    deps.notify({
      kind: "action",
      title: `${run.name}: Medic ${action}`,
      body: verdict.userMessage,
      factoryId: run.factoryId,
      cwd: run.cwd,
      workspaceId: run.workspaceId,
      target: "run",
      ...chatOf(outcome.agentId),
    });
    return { state: "healing", line: `Medic ${action} (the healer's call)` };
  }

  /**
   * Settles the heal Medic is waiting on. Returns the run's line while the heal still has time,
   * or null once it is settled (healed or not) and the run can be diagnosed again.
   */
  async function settle(
    run: RunRef,
    health: RunHealth,
    open: Pending,
    key: string | null,
    at: number,
  ): Promise<{ line: string; healed: boolean } | null> {
    const symptomGone = key !== open.key;
    const action = actionLine(open.heal, health, open.stationId);
    if (symptomGone && moved(open, health)) {
      pending.delete(run.factoryId);
      healerFindings.delete(run.factoryId);
      // Remember how far up the ladder this heal was, in case the same failure is back soon.
      recentlyHealed.set(open.key, { at, tries: tries.get(open.key) ?? 0 });
      forget(ofSymptom(open.key));
      const line = `Healed: ${action}`;
      await log({
        kind: "outcome",
        factoryId: run.factoryId,
        run: run.name,
        action: open.heal,
        outcome: "healed",
        line,
      });
      await report(
        run,
        at,
        line,
        "healed",
        detailOf(open.rule, {
          evidence: open.evidence,
          action: open.heal,
          outcome: "healed",
          recoveryMs: Math.max(0, at - open.at),
        }),
      );
      return { line, healed: true };
    }
    const settled = symptomGone ? at - open.at >= PROGRESS_WINDOW_MS : at - open.at >= SETTLE_MS;
    if (!settled) return { line: `Medic ${action}`, healed: false };
    pending.delete(run.factoryId);
    if (open.rule.id === "healer") {
      healerFindings.set(run.factoryId, {
        key: open.key,
        cause: open.rule.says,
        message: open.rule.ask.choice,
        agentId: typeof open.evidence.agentId === "string" ? open.evidence.agentId : "",
        action,
      });
    }
    await log({
      kind: "outcome",
      factoryId: run.factoryId,
      run: run.name,
      action: open.heal,
      outcome: "no_progress",
      line: `${action} did not help`,
    });
    await report(
      run,
      at,
      `Medic ${action}; it did not help, trying the next step`,
      "healing",
      detailOf(open.rule, { evidence: open.evidence, action: open.heal, outcome: "no_progress" }),
    );
    return null;
  }

  /**
   * Writes the diagnosis down, once, when Medic is about to act or ask on it. A symptom that
   * clears inside its wait (a station idle for a moment between turns) is never written: it
   * filled the ledger with stalls nothing came of.
   */
  async function noteSymptom(run: RunRef, diagnosis: Diagnosis, key: string) {
    if (diagnosed.has(key)) return;
    diagnosed.add(key);
    await log({
      kind: "diagnosis",
      factoryId: run.factoryId,
      run: run.name,
      rule: diagnosis.rule.id,
      ...(diagnosis.stationId ? { stationId: diagnosis.stationId } : {}),
      evidence: diagnosis.evidence,
      line: `${diagnosis.rule.kind}: ${diagnosis.rule.says}`,
    });
  }

  /**
   * A heal the healer chose for this symptom did not help: its finding is still the best account
   * of the run. Used once, and only for the symptom it was about.
   */
  function takeFinding(
    factoryId: string,
    key: string,
  ): { message: string; agentId: string } | undefined {
    const kept = healerFindings.get(factoryId);
    healerFindings.delete(factoryId);
    if (kept?.key !== key) return undefined;
    return {
      message: `The healer found: ${kept.cause} Medic ${kept.action}; it did not help. ${kept.message}`,
      agentId: kept.agentId,
    };
  }

  /** Runs the rule's next heal within budget, or asks once the heals or the budget run out. */
  async function act(
    run: RunRef,
    health: RunHealth,
    diagnosis: Diagnosis,
    key: string,
    at: number,
  ): Promise<{ state: RunHealthState; line: string }> {
    const { rule, stationId } = diagnosis;
    const used = tries.get(key) ?? 0;
    const next = rule.heals[used];
    if (!next || healsThisHour(run.factoryId, at) >= RUN_HEALS_PER_HOUR) {
      const triedLines = triedSoFar(key, rule, used, health, stationId);
      // Rules are out: the healer reasons about it before Medic asks you. Your own decisions stay
      // asks, and so does a sign-in: a provider rule with no heals of its own, or no provider
      // ready at all. While another provider is ready, the wait may be something else.
      const signIn =
        rule.ask.target === "provider_setup" &&
        (rule.heals.length === 0 || health.providerOptions.length === 0);
      // A permission request is yours like any decision: a healer can only repeat that.
      const yoursToAnswer =
        rule.id === "yours_waiting" || rule.id === "waiting_permission" || signIn;
      if (!yoursToAnswer && startHealer(run, health, diagnosis, key, triedLines, false)) {
        return { state: "healing", line: "The healer is looking at this run." };
      }
      return {
        state: "needs_you",
        line: await ask(
          run,
          rule,
          key,
          health.decision?.id ?? null,
          triedLines,
          takeFinding(run.factoryId, key),
        ),
      };
    }
    // A station you pinned is not moved: the step is spent, and the ask says why.
    if (next === "switch_provider" && isPinnedByYou(run.factoryId, stationId)) {
      tries.set(key, used + 1);
      refusals.set(`${key}|${next}`, PINNED);
      return act(run, health, diagnosis, key, at);
    }
    const result = await heal(next, run, health, stationId).catch(
      (error: unknown): ActionResult => ({
        ok: false,
        code: "medic_action_failed",
        message: error instanceof Error ? error.message : String(error),
      }),
    );
    const action = actionLine(
      next,
      health,
      stationId,
      "provider" in result ? result.provider : undefined,
    );
    if (!result.ok) return refused({ run, health, diagnosis, key, at, heal: next, result });
    tries.set(key, used + 1);
    refusals.delete(`${key}|${next}`);
    runHeals.set(run.factoryId, [...(runHeals.get(run.factoryId) ?? []), at]);
    pending.set(run.factoryId, {
      key,
      rule,
      evidence: diagnosis.evidence,
      stationId,
      heal: next,
      at,
      activityRevision: health.activityRevision,
      revision: health.revision,
      stationStates: stationStates(health),
    });
    await log({
      kind: "heal",
      factoryId: run.factoryId,
      run: run.name,
      rule: rule.id,
      action: next,
      line: `${rule.says} Medic ${action}.`,
    });
    await deps.estimates?.healed(run.factoryId).catch(() => {});
    deps.notify({
      kind: "action",
      title: `${run.name}: Medic ${action}`,
      body: rule.says,
      factoryId: run.factoryId,
      cwd: run.cwd,
      workspaceId: run.workspaceId,
      target: "run",
    });
    await report(
      run,
      at,
      `Medic ${action}`,
      "healing",
      detailOf(rule, {
        evidence: diagnosis.evidence,
        action: next,
        outcome: "acting",
        symptomForMs: Math.max(0, at - (firstSeen.get(key) ?? at)),
        ...(used > 0 ? { tried: rule.heals.slice(0, used) } : {}),
      }),
    );
    return { state: "healing", line: `Medic ${action}` };
  }

  /**
   * The Factory would not take a heal. One that raced the run is tried again on the next check's
   * facts; any other refusal spends the step, and the ask says it was refused.
   */
  async function refused(input: {
    run: RunRef;
    health: RunHealth;
    diagnosis: Diagnosis;
    key: string;
    at: number;
    heal: HealKind;
    result: ActionResult;
  }): Promise<{ state: RunHealthState; line: string }> {
    const { run, health, diagnosis, key, at, result } = input;
    const code = result.code ?? "refused";
    const planned = plannedLine(input.heal, health, diagnosis.stationId);
    const raced = RACED.test(code) && (races.get(key) ?? 0) < RACE_RETRIES;
    if (raced) {
      races.set(key, (races.get(key) ?? 0) + 1);
    } else {
      tries.set(key, (tries.get(key) ?? 0) + 1);
      refusals.set(`${key}|${input.heal}`, code);
      runHeals.set(run.factoryId, [...(runHeals.get(run.factoryId) ?? []), at]);
      if (code === PINNED) pinnedByYou.add(`${run.factoryId}|${diagnosis.stationId ?? ""}`);
    }
    await log({
      kind: "heal",
      factoryId: run.factoryId,
      run: run.name,
      rule: diagnosis.rule.id,
      ...(diagnosis.stationId ? { stationId: diagnosis.stationId } : {}),
      action: input.heal,
      outcome: "failed",
      evidence: { code: result.code, message: result.message },
      line: raced
        ? `The run moved as Medic acted (${code}). Medic will ${planned} on the next check.`
        : `Medic could not ${planned}: the Factory refused (${code}).`,
    });
    return { state: "healing", line: `Medic could not act yet: ${code}` };
  }

  /** How long nothing in the run has moved, as far as Medic has watched it. */
  function quietFor(factoryId: string, health: RunHealth, at: number): number {
    const signature = `${String(health.activityRevision)}|${String(health.revision)}|${stationStates(health)}`;
    const seen = lastMoved.get(factoryId);
    if (!seen || seen.signature !== signature) {
      lastMoved.set(factoryId, { signature, since: at });
      return 0;
    }
    return at - seen.since;
  }

  function rowFor(run: RunRef) {
    return (state: RunHealthState, line: string | null): RunStateRow => ({
      factoryId: run.factoryId,
      name: run.name,
      cwd: run.cwd,
      workspaceId: run.workspaceId,
      state,
      line,
      history: history.get(run.factoryId) ?? [],
    });
  }

  /** While the healer thinks the run waits; once it answered, its verdict is acted on. */
  async function healerTurn(
    run: RunRef,
    health: RunHealth,
    at: number,
  ): Promise<{ state: RunHealthState; line: string } | null> {
    const held = deferred.get(run.factoryId);
    if (held) {
      deferred.delete(run.factoryId);
      return takeDeferred(run, health, { ...held, logged: true }, at);
    }
    const consultation = thinking.get(run.factoryId);
    if (!consultation) return null;
    if (!consultation.done) return { state: "healing", line: "The healer is looking at this run." };
    thinking.delete(run.factoryId);
    if (!consultation.outcome) return null;
    if (consultation.outage) {
      return takeDeferred(
        run,
        health,
        {
          outcome: consultation.outcome,
          health: consultation.outage,
          key: consultation.key,
          logged: false,
        },
        at,
      );
    }
    return applyHealer(run, health, consultation.outcome, consultation.key, at);
  }

  /**
   * The daemon answers again. A heal the healer chose while it was down is taken only if the run
   * has not moved since: the restart may have healed it already.
   */
  async function takeDeferred(
    run: RunRef,
    health: RunHealth,
    held: { outcome: HealerOutcome; health: RunHealth; key: string | null; logged: boolean },
    at: number,
  ): Promise<{ state: RunHealthState; line: string } | null> {
    const verdict = held.outcome.verdict;
    const note = (line: string) =>
      log({ kind: "note", factoryId: run.factoryId, run: run.name, rule: "healer", line });
    // A verdict that arrived after the daemon came back has not been written down yet.
    if (!held.logged) {
      await note(
        verdict
          ? `While the daemon was down the healer found: ${verdict.cause} ${verdict.userMessage}`
          : `While the daemon was down the healer could not decide (${held.outcome.problem ?? "no answer"}).`,
      );
    }
    if (!verdict || verdict.action === "none") return null;
    if (changedSince(held.health, health)) {
      await note(
        `The run moved once the daemon was back, so Medic dropped the healer's ${verdict.action}.`,
      );
      return null;
    }
    // Settle the heal against the symptom the run shows now, not the outage it was chosen in.
    const diagnosis = diagnose(health, rules, { quietMs: quietFor(run.factoryId, health, at) });
    if (!diagnosis) {
      await note(
        `Nothing is wrong with the run now the daemon is back, so Medic dropped the healer's ${verdict.action}.`,
      );
      return null;
    }
    return applyHealer(run, health, held.outcome, symptomKey(run.factoryId, diagnosis), at);
  }

  /** Decide and act on one live run; returns its row for the panel. */
  async function checkRun(listed: RunRef, leftAlone: boolean): Promise<RunStateRow> {
    if (leftAlone) return rowFor(listed)("left_alone", null);
    const health = await deps.ports.health(listed);
    if (!health) return lastRows.get(listed.factoryId) ?? rowFor(listed)("healthy", null);
    // Station controls need the run's workspace; the health read names it when the list did not.
    const run = { ...listed, workspaceId: listed.workspaceId ?? health.workspaceId ?? null };
    lastHealth.set(run.factoryId, { run, health });
    await deps.estimates?.observe(run, health).catch(() => {});
    const row = rowFor(run);
    const at = now();
    const open = pending.get(run.factoryId);
    const urgent = takeRequest(run.factoryId, health);
    const fromHealer = await healerTurn(run, health, at);
    if (fromHealer) return row(fromHealer.state, fromHealer.line);
    // A station you paused is yours; Medic restarts only its own pauses and pauses that failed.
    const pausedByYou = health.stations.some(
      (station) =>
        station.controlState !== null &&
        (station.pausedBy ?? "you") === "you" &&
        !station.pauseError,
    );
    if (!open && pausedByYou) {
      if (urgent) {
        await report(
          run,
          at,
          "Medic leaves paused stations to you. Resume the station and press Heal again.",
          "needs_you",
        );
      }
      return row("paused", null);
    }
    const diagnosis = diagnose(health, rules, { quietMs: quietFor(run.factoryId, health, at) });
    const key = diagnosis ? symptomKey(run.factoryId, diagnosis) : null;
    if (open) {
      const settled = await settle(run, health, open, key, at);
      if (settled && !settled.healed) return row("healing", settled.line);
      if (settled?.healed && !diagnosis) return row("healthy", settled.line);
    }
    return respond({ run, health, diagnosis, key, at, row, urgent });
  }

  /**
   * You pressed Heal on the run's Floor: Medic acts now, skipping its waits, with a fresh budget
   * for this run. Returns true once per press.
   */
  function takeRequest(factoryId: string, health: RunHealth): boolean {
    const requested = health.healRequestedAt;
    if (!requested || handledRequests.get(factoryId) === requested) return false;
    handledRequests.set(factoryId, requested);
    if (!handledRequests.has(`${factoryId}|seen`)) {
      // The first sight of a request from before this Medic started is old news.
      handledRequests.set(`${factoryId}|seen`, requested);
      if (now() - Date.parse(requested) > 10 * MINUTE) return false;
    }
    const firstSeenAt = new Map([...firstSeen].filter(([key]) => key.startsWith(`${factoryId}|`)));
    forget(ofRun(factoryId));
    // A press restarts the ladder, not the clock: how long the symptom has held stays known.
    for (const [key, since] of firstSeenAt) firstSeen.set(key, since);
    runHeals.delete(factoryId);
    return true;
  }

  async function respond(input: {
    run: RunRef;
    health: RunHealth;
    diagnosis: Diagnosis | null;
    key: string | null;
    at: number;
    row: ReturnType<typeof rowFor>;
    urgent: boolean;
  }): Promise<RunStateRow> {
    const { run, health, diagnosis, key, at, row, urgent } = input;
    if (!diagnosis || !key) {
      healerFindings.delete(run.factoryId);
      forget(ofRun(run.factoryId));
      if (!urgent) return row("healthy", null);
      // You pressed Heal and no rule sees a problem: ask the healer to look.
      if (startHealer(run, health, null, null, [], true)) {
        return row("healing", "The healer is looking at this run.");
      }
      const line = "Medic checked the run and found nothing to heal.";
      await log({ kind: "note", factoryId: run.factoryId, run: run.name, line });
      await report(run, at, line, "healed");
      return row("healthy", line);
    }
    if (!firstSeen.has(key)) {
      firstSeen.set(key, at);
      const healed = recentlyHealed.get(key);
      if (healed && at - healed.at < RECUR_MS && !tries.has(key)) tries.set(key, healed.tries);
    }
    const heals = diagnosis.rule.heals.length > 0;
    if (heals && !urgent && healAfterMs === 0) {
      await noteSymptom(run, diagnosis, key);
      return row("needs_you", `${diagnosis.rule.says} Auto heal is off: press Heal on the Floor.`);
    }
    // Your auto heal time caps how long a rule waits; rules that act at once still do.
    const hold = heals
      ? Math.min(diagnosis.rule.holdsForMs, healAfterMs)
      : diagnosis.rule.holdsForMs;
    if (!urgent && at - (firstSeen.get(key) ?? at) < hold) {
      return heals ? row("healing", `Watching: ${diagnosis.rule.says}`) : row("healthy", null);
    }
    await noteSymptom(run, diagnosis, key);
    const outcome = await act(run, health, diagnosis, key, at);
    return row(outcome.state, outcome.line);
  }

  async function checkFactoryPlugin(at: number): Promise<void> {
    factoryDownSince ??= at;
    const host = await deps.ports.factoryPlugin().catch(() => "missing" as const);
    const silentFor = at - factoryDownSince;
    if (
      host === "running" &&
      silentFor >= FACTORY_SILENT_RELOAD_MS &&
      (factoryReloadedAt === null || at - factoryReloadedAt >= FACTORY_RELOAD_SPACING_MS)
    ) {
      factoryReloadedAt = at;
      await log({
        kind: "heal",
        action: "reload_factory_plugin",
        line: "The Factory plugin stopped answering. Medic restarted it.",
      });
      await deps.ports.reloadFactoryPlugin().catch(async (error: unknown) => {
        await log({
          kind: "heal",
          action: "reload_factory_plugin",
          outcome: "failed",
          line: `Could not restart the Factory plugin: ${error instanceof Error ? error.message : String(error)}`,
        });
      });
      return;
    }
    if (silentFor >= FACTORY_DOWN_ASK_MS && !factoryAsked) {
      factoryAsked = true;
      const line =
        "The Factory plugin has been down for ten minutes and Medic could not bring it back.";
      await log({ kind: "ask", line });
      deps.notify({
        kind: "ask",
        title: "The Factory needs you",
        body: `${line} Open Settings → Plugins to see its error.`,
        factoryId: "",
        cwd: "",
        workspaceId: null,
        target: "run",
      });
    }
  }

  /**
   * Which model Medic may reason with, checked every few minutes. With no provider ready, Medic
   * asks you once to sign in rather than guess at failures it cannot reason about.
   */
  async function checkModel(at: number): Promise<void> {
    if (modelCheckedAt !== null && at - modelCheckedAt < MODEL_CHECK_MS) return;
    const providers = await deps.ports.providers().catch(() => null);
    if (!providers) return;
    providersSeen = providers;
    healerModel = resolveHealerModel(model, providers);
    // A daemon that just started is still asking its providers: look again next check.
    if (!healerModel && providers.some((entry) => entry.loading)) return;
    modelCheckedAt = at;
    modelInUse = healerModel ? `${healerModel.provider}/${healerModel.model}` : null;
    if (healerModel) {
      modelAsked = false;
      return;
    }
    if (modelAsked) return;
    modelAsked = true;
    const line =
      "No signed-in provider can run the healer read-only (with a plan or chat mode), so Medic cannot reason about failures its rules do not cover.";
    await log({ kind: "ask", line });
    deps.notify({
      kind: "ask",
      title: "Factory Medic needs a model",
      body: `${line} Sign in to a provider in Settings → Providers.`,
      factoryId: "",
      cwd: "",
      workspaceId: null,
      target: "provider_setup",
    });
  }

  /**
   * The machine under the runs. A nearly full disk or short memory fails runs in ways no station
   * rule heals, so Medic asks: it frees nothing without you.
   */
  async function checkMachine(at: number, workingRuns: number): Promise<void> {
    if (!deps.machine) return;
    if (machineCheckedAt !== null && at - machineCheckedAt < MACHINE_CHECK_MS) return;
    machineCheckedAt = at;
    const facts = await deps.machine().catch(() => null);
    if (!facts) return;
    if (diskIsLow(facts) && (diskAskedAt === null || at - diskAskedAt >= DISK_ASK_SPACING_MS)) {
      diskAskedAt = at;
      const free = gigabytes(facts.diskFreeBytes ?? 0);
      const junk = await deps.ports.storageSuggestions().catch(() => null);
      const body =
        junk && junk.count > 0
          ? `The disk has ${free} free. Medic can free about ${gigabytes(junk.bytes)} by removing ${String(junk.count)} finished Factory runs. Review them in Settings → Factory → Storage.`
          : `The disk has ${free} free and there are no Factory leftovers to remove. Free some space so runs can keep writing.`;
      await log({ kind: "ask", line: `Disk nearly full. ${body}` });
      deps.notify({
        kind: "ask",
        title: "Disk nearly full",
        body,
        factoryId: "",
        cwd: "",
        workspaceId: null,
        target: "factory_settings",
      });
    }
    if (
      memoryIsShort(facts) &&
      workingRuns > 1 &&
      (memoryAskedAt === null || at - memoryAskedAt >= MEMORY_ASK_SPACING_MS)
    ) {
      memoryAskedAt = at;
      const body = `Memory is short (${String(facts.memoryFreePercent)}% free) with ${String(workingRuns)} Factory runs working. Run one at a time: Settings → Factory → parallel runs.`;
      await log({ kind: "ask", line: body });
      deps.notify({
        kind: "ask",
        title: "Memory is short",
        body,
        factoryId: "",
        cwd: "",
        workspaceId: null,
        target: "factory_settings",
      });
    }
  }

  /**
   * The providers Medic reaches through their own CLIs: what Settings shows, and the healer's
   * model while the daemon is down. Checked every half hour, and more often during an outage.
   */
  async function checkDirect(at: number, down: boolean): Promise<void> {
    if (!deps.direct) return;
    // Your model choice applies at once; the survey behind it is slower.
    if (directFacts) directModel = resolveHealerModel(model, directReadiness(directFacts));
    const every = down ? DIRECT_CHECK_DOWN_MS : DIRECT_CHECK_UP_MS;
    if (surveying || (directCheckedAt !== null && at - directCheckedAt < every)) return;
    directCheckedAt = at;
    surveying = true;
    const survey = (async () => {
      try {
        const facts = await withDeadline(deps.direct!.survey(), SURVEY_DEADLINE_MS);
        directFacts = facts;
        directModel = resolveHealerModel(model, directReadiness(facts));
      } catch {
        // A provider that never answers leaves the last survey in place.
      } finally {
        surveying = false;
      }
    })();
    // The survey starts every provider's CLI: never on the watch loop while the daemon answers.
    if (down) await survey;
  }

  /**
   * The daemon does not answer. Medic still diagnoses: the healer looks at each run it was
   * watching through the provider's own CLI, the ledger keeps what it found, and you are asked.
   * Heals wait for the daemon; Medic never restarts it (the desktop watchdog does).
   */
  async function whileDaemonDown(at: number): Promise<void> {
    for (const [factoryId, consultation] of thinking) {
      if (!consultation.done || !consultation.outage) continue;
      thinking.delete(factoryId);
      const known = lastHealth.get(factoryId);
      if (!known || !consultation.outcome) continue;
      const result = await deferHealer(known.run, consultation.outage, consultation);
      lastRows.set(factoryId, rowFor(known.run)(result.state, result.line));
    }
    const since = daemonDownSince ?? at;
    if (at - since < OUTAGE_HEALER_MS) return;
    // One consultation at a time: each starts a provider CLI, maybe on a machine short of memory.
    const outageConsult = [...thinking.values()].some((entry) => entry.outage && !entry.done);
    const candidate = outageConsult ? undefined : nextOutageRun();
    if (candidate) {
      const downSince = new Date(since).toISOString();
      const logTail = (await deps.daemonLog?.().catch(() => [])) ?? [];
      const { run, health } = candidate;
      const row = lastRows.get(run.factoryId);
      if (
        startHealer(run, health, null, `${run.factoryId}|outage|${downSince}`, [], false, {
          downSince,
          logTail,
        }) &&
        row
      ) {
        lastRows.set(run.factoryId, {
          ...row,
          state: "healing",
          line: "The daemon is down. The healer is looking at this run.",
        });
      }
    }
    if (at - since < OUTAGE_ASK_MS || outageAsked) return;
    outageAsked = true;
    const line = directModel
      ? "The daemon has not answered for ten minutes. Medic is holding its heals until it does."
      : "The daemon has not answered for ten minutes, and no provider Medic can reach without it can run the healer read-only.";
    await log({ kind: "ask", line });
    deps.notify({
      kind: "ask",
      title: "openKals daemon is down",
      body: `${line} Quit and reopen open-Factory if it does not come back.`,
      factoryId: "",
      cwd: "",
      workspaceId: null,
      target: "run",
    });
  }

  /**
   * The next run the healer looks at during an outage: a run that was already unwell, and no
   * pending heal of Medic's own. With every run healthy, one run stands in for the outage itself.
   */
  function nextOutageRun(): { run: RunRef; health: RunHealth } | undefined {
    const since = daemonDownSince === null ? "" : new Date(daemonDownSince).toISOString();
    const watched = [...lastHealth.values()].filter(({ run }) => {
      const row = lastRows.get(run.factoryId);
      return (
        row !== undefined &&
        row.state !== "left_alone" &&
        row.state !== "paused" &&
        !pending.has(run.factoryId) &&
        !deferred.has(run.factoryId) &&
        !consulted.has(`${run.factoryId}|outage|${since}`)
      );
    });
    const unwell = watched.find(({ run }) => lastRows.get(run.factoryId)?.state !== "healthy");
    if (unwell) return unwell;
    if (outageProbed) return undefined;
    outageProbed = true;
    return watched[0];
  }

  /** A verdict reached while the daemon is down: noted, asked, or held until it answers. */
  async function deferHealer(
    run: RunRef,
    health: RunHealth,
    consultation: { outcome: HealerOutcome | null; key: string | null },
  ): Promise<{ state: RunHealthState; line: string }> {
    const outcome = consultation.outcome!;
    const verdict = outcome.verdict;
    const evidence = { model: outcome.model, via: "direct", confidence: verdict?.confidence };
    const waiting = { state: "healing" as const, line: "The daemon is down. Medic waits for it." };
    if (!verdict) {
      await log({
        kind: "note",
        factoryId: run.factoryId,
        run: run.name,
        rule: "healer",
        evidence,
        line: `The daemon is down and the healer could not decide (${outcome.problem ?? "no answer"}).`,
      });
      return waiting;
    }
    if (verdict.action === "none") {
      await log({
        kind: "note",
        factoryId: run.factoryId,
        run: run.name,
        rule: "healer",
        evidence,
        line: `The daemon is down. The healer found nothing wrong with the run itself: ${verdict.userMessage}`,
      });
      return waiting;
    }
    const kind = verdict.action as HealKind;
    const rule = healerRule(verdict);
    const askKey = consultation.key ?? `${run.factoryId}|outage|`;
    if (verdict.action === "ask" || !HEALER_HEALS.has(kind)) {
      const line = await ask(run, rule, askKey, health.decision?.id ?? null, [], {
        message: `The daemon is down. ${verdict.userMessage}`,
      });
      return { state: "needs_you", line };
    }
    deferred.set(run.factoryId, { outcome, health, key: consultation.key });
    const stationId = verdict.stationId ?? health.failure?.stationId ?? null;
    const planned = plannedLine(kind, health, stationId);
    await log({
      kind: "heal",
      factoryId: run.factoryId,
      run: run.name,
      rule: "healer",
      action: kind,
      outcome: "skipped",
      evidence,
      line: `The healer found: ${verdict.cause} The daemon is down, so Medic will ${planned} once it answers.`,
    });
    const line = `The daemon is down. Medic will ${planned} once it answers.`;
    // Medic acts on its own once the daemon answers; the notice asks you only about the daemon.
    deps.notify({
      kind: "ask",
      title: `${run.name} waits for the daemon`,
      body: `${verdict.userMessage} Medic will ${planned} once the daemon answers.`,
      factoryId: run.factoryId,
      cwd: run.cwd,
      workspaceId: run.workspaceId,
      target: "run",
    });
    return { state: "healing", line };
  }

  /** Legacy/finite runs retain the inactivity guard; active unlimited runs may recover next day. */
  async function isDormant(run: RunRef, at: number): Promise<boolean> {
    if (run.runUntilComplete === true) return false;
    let worked: number | null = null;
    if (deps.lastWorkedAt) worked = await deps.lastWorkedAt(run).catch(() => null);
    else if (run.lastActivityAt) worked = Date.parse(run.lastActivityAt);
    return worked === null || !Number.isFinite(worked) || at - worked > DORMANT_MS;
  }

  /** An old run Medic leaves alone still answers the Heal button. */
  async function healPressed(run: RunRef, at: number): Promise<boolean> {
    const requested = await deps.readHealRequest?.(run).catch(() => null);
    if (!requested || handledRequests.get(run.factoryId) === requested) return false;
    return at - Date.parse(requested) < 10 * MINUTE;
  }

  /** A run Medic watched has finished: write its estimated-against-actual row. */
  async function closeBook(run: RunRef): Promise<void> {
    const book = deps.estimates;
    if (!book || !(await book.tracks(run.factoryId).catch(() => false))) return;
    const finalHealth = await deps.ports.health(run).catch(() => null);
    await book.finish(run, finalHealth).catch(() => {});
  }

  async function writeState(
    enabled: boolean,
    factory: MedicState["medic"]["factory"],
    rows: RunStateRow[],
  ) {
    await deps.store.writeState({
      schemaVersion: 1,
      updatedAt: new Date(now()).toISOString(),
      medic: {
        pid,
        startedAt,
        enabled,
        model,
        modelInUse,
        daemon: daemonDown ? "down" : "up",
        factory,
        ...(directFacts
          ? {
              direct: directReach(directFacts),
              directCheckedAt: directCheckedAt ? new Date(directCheckedAt).toISOString() : null,
            }
          : {}),
      },
      runs: rows,
    });
  }

  /** One pass over every live run. Not re-entrant: a slow pass skips the next tick. */
  async function check(): Promise<void> {
    if (running) return;
    running = true;
    try {
      const at = now();
      await deps.store.writeHeartbeat(pid, new Date(at).toISOString());
      const config = await deps.store.readConfig();
      model = config.model || "auto";
      healAfterMs = (config.healAfterSeconds ?? 60) * 1000;
      if (!config.enabled) {
        await writeState(false, "unknown", []);
        return;
      }
      const answers = await deps.ports.daemonAnswers().catch(() => false);
      if (!answers) {
        if (!daemonDown) {
          daemonDown = true;
          daemonDownSince = at;
          await log({
            kind: "outage",
            line: "The daemon stopped answering. Medic waits for it to come back.",
          });
        }
        await checkDirect(at, true);
        await whileDaemonDown(at);
        await writeState(true, "unknown", [...lastRows.values()]);
        return;
      }
      if (daemonDown) {
        daemonDown = false;
        daemonDownSince = null;
        outageAsked = false;
        outageProbed = false;
        await log({ kind: "recovered", line: "The daemon answers again." });
      }
      await checkModel(at);
      if (at - startedAtMs >= MINUTE) await checkDirect(at, false);
      const runs = await deps.ports.listRuns().catch(() => null);
      if (!runs) {
        await checkFactoryPlugin(at);
        await writeState(true, "down", [...lastRows.values()]);
        return;
      }
      if (factoryDownSince !== null) {
        factoryDownSince = null;
        factoryAsked = false;
        await log({ kind: "recovered", line: "The Factory plugin answers again." });
      }
      await checkMachine(at, runs.filter((run) => run.status === "running").length);
      const rows: RunStateRow[] = [];
      for (const run of runs) {
        const dormant = LIVE_STATUSES.has(run.status) && (await isDormant(run, at));
        if (!LIVE_STATUSES.has(run.status) || (dormant && !(await healPressed(run, at)))) {
          pending.delete(run.factoryId);
          lastHealth.delete(run.factoryId);
          deferred.delete(run.factoryId);
          healerFindings.delete(run.factoryId);
          if (FINISHED_STATUSES.has(run.status)) await closeBook(run);
          continue;
        }
        const row = await checkRun(run, config.leaveAlone.includes(run.factoryId)).catch(
          (): RunStateRow =>
            lastRows.get(run.factoryId) ?? {
              factoryId: run.factoryId,
              name: run.name,
              cwd: run.cwd,
              workspaceId: run.workspaceId,
              state: "healthy",
              line: null,
              history: history.get(run.factoryId) ?? [],
            },
        );
        lastRows.set(run.factoryId, row);
        rows.push(row);
      }
      for (const id of lastRows.keys()) {
        if (!rows.some((row) => row.factoryId === id)) lastRows.delete(id);
      }
      await writeState(true, "up", rows);
    } finally {
      running = false;
    }
  }

  return { check };
}
