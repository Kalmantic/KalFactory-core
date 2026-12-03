import type { AskTarget, HealKind, RunHealth, StationHealth } from "./types.js";

// The rule table (design/factory-medic.md §14). Rows are data: adding a heal for a new
// symptom means adding a row here, not writing new code. First match wins, so order is
// specific before general.

interface StationMatch {
  status?: string[];
  agentActivity?: string[];
  /**
   * Match a paused station: one Medic paused itself, one whose turn was cut off with no pause
   * asked, or one whose pause got stuck.
   */
  paused?: "medic" | "interrupted" | "failed";
}

interface RuleMatch {
  status?: string[];
  engineAttached?: boolean;
  /** "none": no decision pending; "any": some decision; a list: one of these ids. */
  decision?: "none" | "any" | string[];
  /** Decisions Medic never acts or asks on: the user's own approvals. */
  decisionNot?: string[];
  /** The decision must offer this option. */
  offers?: string;
  /** Matched against the failure code, then its message. */
  failure?: RegExp;
  station?: StationMatch;
  /** No station is working: none started with a running, starting or asking agent. */
  idle?: boolean;
  /** Nothing in the run has moved for at least this long. */
  quietForMs?: number;
}

/** What the run's check knows beyond its health: how long nothing has moved. */
export interface DiagnoseContext {
  quietMs: number;
}

export interface MedicRule {
  id: string;
  /** The R10 kind this rule sorts a failure into. */
  kind: string;
  /** What broke, for the ledger and the ask. */
  says: string;
  match: RuleMatch;
  /** How long the symptom must hold before Medic acts, so the Factory's own retry goes first. */
  holdsForMs: number;
  /** Heals tried in order, each within its budget. Empty: ask straight away. */
  heals: HealKind[];
  ask: { target: AskTarget; choice: string };
}

const MINUTE = 60_000;
const PROVIDER_REFUSED = /provider|quota|rate[_-]?limit|overload|capacity|binding|unavailable/i;
const CREDENTIALS =
  /authenticat|credential|sign[_ -]?in|signed[_ -]?out|log[_ -]?in|unauthori|api[_ -]?key/i;
const CHECKER_PROTOCOL = /^host_verification_(request_exhausted|required)$/;
const ENVIRONMENT = /environment|visual_inspection_unavailable|eaddrinuse|port .* in use|browser/i;
const AGENT_GONE = ["missing", "closed", "error"];
const WORKING = new Set(["running", "initializing", "permission"]);
/**
 * Decisions that are yours: approving the plan or a gap, a run you stopped, a recovery to
 * confirm, an intent to review, a paid dependency. Medic never answers these (R18); it only
 * reminds you once the run has waited a while.
 */
export const YOURS = [
  "accept_plan",
  "accept_gap",
  "archived_restart",
  "confirm_recovery",
  "legacy_intent_damaged",
  "legacy_intent_mismatched",
  "legacy_intent_review",
  "paid_dependency",
  "managed_pi_recovery_required",
  "review_exhausted",
];

export const MEDIC_RULES: readonly MedicRule[] = [
  {
    id: "review_exhausted",
    kind: "review loop out of rounds",
    says: "The Maker and the Checker ran out of review rounds without agreeing.",
    match: { decision: ["review_exhausted"] },
    holdsForMs: 0,
    heals: [],
    ask: {
      target: "decision",
      choice: "Read the Checker's findings and choose: start a repair, or stop.",
    },
  },
  {
    id: "credentials_missing",
    kind: "credentials missing",
    says: "A station's provider needs you to sign in.",
    match: { decision: "any", decisionNot: ["accept_plan"], failure: CREDENTIALS },
    holdsForMs: 0,
    heals: [],
    ask: { target: "provider_setup", choice: "Sign in to the provider, then Retry the station." },
  },
  {
    id: "checker_protocol",
    kind: "Checker protocol mistake",
    says: "The Checker's browser request named targets the page does not have.",
    match: { decision: ["station_failed"], offers: "retry", failure: CHECKER_PROTOCOL },
    holdsForMs: 0,
    heals: ["retry"],
    ask: { target: "decision", choice: "Retry the Checker, or stop the run." },
  },
  {
    id: "provider_refused",
    kind: "provider refused",
    says: "A station's provider refused the work.",
    match: { decision: ["station_failed"], failure: PROVIDER_REFUSED },
    holdsForMs: MINUTE,
    heals: ["switch_provider", "retry"],
    ask: {
      target: "provider_setup",
      choice: "Check the provider, or pick another one for the station.",
    },
  },
  {
    id: "waiting_for_provider",
    kind: "provider out of quota or down",
    says: "The run has waited a long time for its provider.",
    match: { decision: ["waiting_for_provider"] },
    holdsForMs: 15 * MINUTE,
    heals: ["switch_provider", "retry"],
    ask: {
      target: "provider_setup",
      choice: "Check the provider, or pick another one for the station.",
    },
  },
  {
    id: "environment_block",
    kind: "environment block",
    says: "The machine blocked a station: a port, the browser or a missing tool.",
    match: { decision: "any", decisionNot: ["accept_plan"], failure: ENVIRONMENT },
    holdsForMs: 0,
    heals: [],
    ask: { target: "run", choice: "Fix what the run names, then Retry." },
  },
  {
    id: "station_failed_retryable",
    kind: "station failed",
    says: "A station failed and the Factory offers Retry.",
    match: { decision: ["station_failed"], offers: "retry" },
    holdsForMs: 0,
    heals: ["retry"],
    ask: { target: "decision", choice: "Retry the station, or stop the run." },
  },
  {
    id: "engine_detached",
    kind: "daemon restarted",
    says: "The daemon restarted under the run, so its engine is detached.",
    match: { status: ["running"], engineAttached: false, decision: "none" },
    // The Factory re-attaches by itself at 2 s, 1 min and 5 min.
    holdsForMs: 7 * MINUTE,
    heals: ["resume"],
    ask: { target: "run", choice: "Resume the run, or stop it." },
  },
  {
    id: "agent_gone",
    kind: "agent process gone",
    says: "A working station lost its agent.",
    match: {
      status: ["running"],
      engineAttached: true,
      decision: "none",
      station: { status: ["started"], agentActivity: AGENT_GONE },
    },
    holdsForMs: 2 * MINUTE,
    heals: ["restart_station"],
    ask: { target: "run", choice: "Open the station and restart it, or stop the run." },
  },
  {
    id: "medic_pause_left",
    kind: "station paused by a failure",
    says: "A station Medic paused to restart was left paused.",
    match: {
      status: ["running"],
      engineAttached: true,
      decision: "none",
      station: { paused: "medic" },
    },
    holdsForMs: MINUTE,
    heals: ["resume_station"],
    ask: { target: "run", choice: "Open the station and resume it." },
  },
  {
    id: "turn_interrupted",
    kind: "station paused by a failure",
    says: "A station's turn was cut off, for example by the daemon going down, and it was left paused.",
    match: {
      status: ["running"],
      engineAttached: true,
      decision: "none",
      station: { paused: "interrupted" },
    },
    holdsForMs: 2 * MINUTE,
    heals: ["resume_station"],
    ask: { target: "run", choice: "Open the station and resume it." },
  },
  {
    id: "pause_failed",
    kind: "station paused by a failure",
    says: "A station could not pause cleanly and is stuck between running and paused.",
    match: { status: ["running"], decision: "none", station: { paused: "failed" } },
    holdsForMs: 2 * MINUTE,
    heals: ["recover"],
    ask: { target: "run", choice: "Open the run and Recover it." },
  },
  {
    id: "waiting_permission",
    kind: "permission",
    says: "A station has waited a while for your permission.",
    match: {
      status: ["running"],
      decision: "none",
      station: { status: ["started"], agentActivity: ["permission"] },
    },
    // A station waiting on you does nothing until you answer, so Medic says so early.
    holdsForMs: 2 * MINUTE,
    heals: [],
    ask: { target: "run", choice: "Open the station and answer its permission request." },
  },
  {
    id: "station_stalled",
    kind: "station stalled",
    says: "A working station's agent stopped without finishing.",
    match: {
      status: ["running"],
      engineAttached: true,
      decision: "none",
      station: { status: ["started"], agentActivity: ["idle", "finished"] },
    },
    holdsForMs: 10 * MINUTE,
    heals: ["steer", "restart_station"],
    ask: { target: "run", choice: "Open the station and steer it, or stop the run." },
  },
  {
    id: "modes_missing",
    kind: "credentials missing",
    says: "A provider the run needs has no permission modes set up.",
    match: { decision: ["modes_missing"] },
    holdsForMs: 0,
    heals: [],
    ask: { target: "provider_setup", choice: "Open the provider's setup, then Retry." },
  },
  {
    id: "yours_waiting",
    kind: "decision only you can make",
    says: "The run has waited on a decision only you can make.",
    match: { decision: YOURS.filter((id) => id !== "accept_plan") },
    holdsForMs: 10 * MINUTE,
    heals: [],
    ask: { target: "decision", choice: "Open the run and answer its decision." },
  },
  // Unknown failures: Medic has no specific rule, so it climbs a generic ladder before it asks.
  // Retry when the Factory offers it, then the Factory's own Recover, which diagnoses the run
  // itself. Every step is recorded with its evidence so the pattern can be studied later.
  {
    id: "unknown_retryable",
    kind: "unknown",
    says: "The run stopped on a failure Medic has no rule for; the Factory offers Retry.",
    match: { decision: "any", decisionNot: YOURS, offers: "retry" },
    holdsForMs: MINUTE,
    heals: ["retry", "recover"],
    ask: { target: "decision", choice: "Open the run and choose Retry or Stop." },
  },
  {
    id: "unknown_decision",
    kind: "unknown",
    says: "The run is waiting on a decision Medic has no rule for.",
    match: { decision: "any", decisionNot: YOURS },
    holdsForMs: 2 * MINUTE,
    heals: ["recover"],
    ask: { target: "decision", choice: "Open the run and answer its decision." },
  },
  {
    id: "run_quiet",
    kind: "unknown",
    says: "The run says it is working, but no station is and nothing has moved.",
    match: { status: ["running"], decision: "none", idle: true, quietForMs: 30 * MINUTE },
    holdsForMs: 0,
    heals: ["recover"],
    ask: { target: "run", choice: "Open the run and Recover it, or stop it." },
  },
];

export interface Diagnosis {
  rule: MedicRule;
  stationId: string | null;
  evidence: Record<string, unknown>;
}

function matchesPause(station: StationHealth, paused: StationMatch["paused"]): boolean {
  if (paused === "medic") return station.controlState === "paused" && station.pausedBy === "medic";
  if (paused === "interrupted") {
    return station.controlState === "paused" && station.pausedBy === "interrupted";
  }
  if (paused === "failed") return station.controlState === "pausing" && Boolean(station.pauseError);
  // Otherwise only a running station matches; a station you paused is yours.
  return station.controlState === null;
}

function matchesStation(station: StationHealth, match: StationMatch): boolean {
  if (match.status && !match.status.includes(station.status)) return false;
  if (match.agentActivity && !match.agentActivity.includes(station.agentActivity ?? "")) {
    return false;
  }
  return matchesPause(station, match.paused);
}

function matchesDecision(decision: RunHealth["decision"], match: RuleMatch): boolean {
  if (match.decision === "none") return decision === null;
  if (match.decision === "any" && !decision) return false;
  if (Array.isArray(match.decision) && !(decision && match.decision.includes(decision.id))) {
    return false;
  }
  if (decision && match.decisionNot?.includes(decision.id)) return false;
  return !match.offers || Boolean(decision?.optionIds.includes(match.offers));
}

function matchesFailure(failure: RunHealth["failure"], pattern: RegExp | undefined): boolean {
  if (!pattern) return true;
  if (!failure) return false;
  return pattern.test(failure.code ?? "") || pattern.test(failure.message);
}

function matchesQuiet(health: RunHealth, match: RuleMatch, context: DiagnoseContext): boolean {
  if (match.quietForMs !== undefined && context.quietMs < match.quietForMs) return false;
  if (!match.idle) return true;
  return !health.stations.some(
    (station) => station.status === "started" && WORKING.has(station.agentActivity ?? ""),
  );
}

function matchesRun(health: RunHealth, match: RuleMatch, context: DiagnoseContext): boolean {
  if (!matchesQuiet(health, match, context)) return false;
  if (match.status && !match.status.includes(health.status)) return false;
  if (match.engineAttached !== undefined && match.engineAttached !== health.engineAttached) {
    return false;
  }
  return matchesDecision(health.decision, match) && matchesFailure(health.failure, match.failure);
}

/** The first rule the run matches, with the station it names and the facts it matched on (R11). */
export function diagnose(
  health: RunHealth,
  rules: readonly MedicRule[] = MEDIC_RULES,
  context: DiagnoseContext = { quietMs: 0 },
): Diagnosis | null {
  for (const rule of rules) {
    if (!matchesRun(health, rule.match, context)) continue;
    if (rule.match.station) {
      const station = health.stations.find((candidate) =>
        matchesStation(candidate, rule.match.station!),
      );
      if (!station) continue;
      return {
        rule,
        stationId: station.id,
        evidence: {
          status: health.status,
          station: station.id,
          stationStatus: station.status,
          agentActivity: station.agentActivity,
        },
      };
    }
    return {
      rule,
      stationId: health.failure?.stationId ?? null,
      evidence: {
        status: health.status,
        engineAttached: health.engineAttached,
        decision: health.decision?.id ?? null,
        failureCode: health.failure?.code ?? null,
      },
    };
  }
  return null;
}
