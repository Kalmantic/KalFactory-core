import type { DirectProviderFacts, LedgerEntry, RunHealth, RunRef } from "./types.js";

// The healer agent (design/factory-medic.md "Reasoning about what no rule covers"). When Medic's
// rules run out, it starts an ordinary openKals agent, "Healer · <run>", in the run's project,
// read-only, with the run's facts. You can open the chat and talk to it like any agent. Its last
// message is a JSON verdict: one of Medic's heals, or what only you can do. Medic acts on it.

export const HEALER_ACTIONS = [
  "none",
  "retry",
  "recover",
  "resume",
  "restart_station",
  "switch_provider",
  "steer",
  "ask",
] as const;

export type HealerAction = (typeof HEALER_ACTIONS)[number];

export interface HealerVerdict {
  cause: string;
  action: HealerAction;
  stationId: string | null;
  steerText: string | null;
  userMessage: string;
  confidence: "low" | "medium" | "high";
}

export const HEALER_VERDICT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["cause", "action", "stationId", "steerText", "userMessage", "confidence"],
  properties: {
    cause: { type: "string", minLength: 1, maxLength: 600 },
    action: { type: "string", enum: [...HEALER_ACTIONS] },
    stationId: { type: ["string", "null"] },
    steerText: { type: ["string", "null"], maxLength: 1200 },
    userMessage: { type: "string", minLength: 1, maxLength: 800 },
    confidence: { type: "string", enum: ["low", "medium", "high"] },
  },
} as const;

export interface HealerInput {
  run: RunRef;
  health: RunHealth;
  symptom: { rule: string; kind: string; says: string } | null;
  tried: string[];
  ledger: LedgerEntry[];
  requested: boolean;
  /** Set while the daemon does not answer: Medic reached this healer without it. */
  daemon?: { downSince: string; logTail: string[] } | null;
}

/**
 * A healer Medic reached through the provider's own CLI while the daemon was down. It has no
 * chat in openKals, so notices about it open the run instead.
 */
export const DIRECT_HEALER_PREFIX = "direct:";

export function isDirectHealer(agentId: string): boolean {
  return agentId.startsWith(DIRECT_HEALER_PREFIX);
}

/**
 * Reads the healer's verdict. Only a known action is required; a missing explanation is filled
 * in, so a terse but clear answer still heals.
 */
export function parseHealerVerdict(raw: unknown): HealerVerdict | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (!HEALER_ACTIONS.includes(value.action as HealerAction)) return null;
  const text = (key: string) =>
    typeof value[key] === "string" && (value[key] as string).trim()
      ? (value[key] as string).trim()
      : null;
  const cause =
    text("cause") ?? text("reason") ?? text("explanation") ?? "The healer did not say why.";
  return {
    cause,
    action: value.action as HealerAction,
    stationId: text("stationId"),
    steerText: text("steerText"),
    userMessage: text("userMessage") ?? cause,
    confidence:
      value.confidence === "high" || value.confidence === "low" ? value.confidence : "medium",
  };
}

export function buildHealerPrompt(input: HealerInput): string {
  const facts = {
    run: {
      name: input.run.name,
      folder: input.run.cwd,
      status: input.health.status,
      kind: input.health.mode ?? null,
    },
    engineAttached: input.health.engineAttached,
    decision: input.health.decision,
    failure: input.health.failure,
    stations: input.health.stations.map((station) => ({
      id: station.id,
      name: station.label,
      role: station.role,
      status: station.status,
      agent: station.agentActivity,
      paused: station.controlState,
      provider: station.provider,
      waitsOn: station.dependsOn ?? [],
    })),
    readyProvidersForASwitch: input.health.providerOptions,
    whatMedicSaw: input.symptom,
    alreadyTried: input.tried,
    medicLog: input.ledger.slice(-20).map((entry) => `${entry.at} ${entry.kind}: ${entry.line}`),
    thePersonPressedHeal: input.requested,
    ...(input.daemon
      ? { daemonDownSince: input.daemon.downSince, daemonLogTail: input.daemon.logTail }
      : {}),
  };
  return [
    "You are the Healer for an openKals Factory run. The run is stuck or failing and Factory Medic's rules did not fix it.",
    "You may read files in the project and its .openfactory folder to understand what happened. Do not run shell commands and do not change any file; requests to run tools are refused.",
    "First decide whether anything is wrong. A queued station has no agent yet; that is normal while a station before it is still working. A station whose agent is running is working. A completed or accepted station is done, and its agent is gone because it finished. A provider in readyProvidersForASwitch is signed in and ready. If the run is progressing, the action is none.",
    "Otherwise choose ONE action Medic will take, or say why only the person can help:",
    "- none: nothing is wrong; the run is progressing.",
    "- retry: run the failed station again (only when the decision offers retry).",
    "- recover: the Factory's own Recover; it resumes, retries or continues the run in a linked run. Use it when every station is done but the run never finished.",
    "- resume: re-attach a run whose engine is detached.",
    "- restart_station: pause and resume one station (give stationId).",
    "- switch_provider: move one station to another ready provider (give stationId; Medic picks the provider).",
    "- steer: tell one station's agent what to do next (give stationId and steerText).",
    "- ask: only the person can fix it: a sign-in, a payment, a product decision, a broken machine.",
    "Do not repeat an action in alreadyTried unless nothing else fits. Never approve a plan, pass a review or deliver.",
    ...(input.daemon
      ? [
          "The openKals daemon is not answering (daemonDownSince); the facts are from Medic's last check before it went down, and daemonLogTail is the end of its log. Medic can run no action until the daemon is back: choose the action Medic should take once it answers, and say in userMessage what you found, including why the daemon stopped if the log shows it.",
        ]
      : []),
    "userMessage is shown to the person: say plainly what you found and what Medic is doing, or exactly what they must do.",
    "End with only this JSON object, every field present:",
    '{"cause":"…","action":"none","stationId":null,"steerText":null,"userMessage":"…","confidence":"medium"}',
    "",
    "Facts:",
    JSON.stringify(facts, null, 2),
  ].join("\n");
}

export interface HealerPorts {
  /** Starts the healer chat in the run's project; returns its agent id. */
  startHealer(
    run: RunRef,
    input: {
      prompt: string;
      provider: string;
      model: string;
      modeId: string;
      outputSchema: Record<string, unknown>;
    },
  ): Promise<string>;
  /** Waits for the healer's reply, after an optional follow-up. */
  healerAnswer(
    agentId: string,
    followUp?: string,
  ): Promise<{ text: string | null; problem: string | null }>;
  /** Ends a healer that has no chat to keep; one in openKals stays for you to open. */
  releaseHealer?(agentId: string): Promise<void>;
}

/**
 * The healer ports through a provider's own CLI, for when the daemon does not answer. Declared
 * here, apart from its implementation, so Medic's core depends on no server package.
 */
export interface DirectPorts extends HealerPorts {
  /** The host's providers, in its order, checked through their own CLIs. */
  survey(): Promise<DirectProviderFacts[]>;
  /** Ends every healer still open, so no provider CLI outlives Medic. */
  close(): Promise<void>;
}

export interface HealerOutcome {
  agentId: string;
  model: string;
  verdict: HealerVerdict | null;
  problem: string | null;
}

function extractJson(text: string | null): unknown {
  if (!text) return null;
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

/** One consultation: start the healer chat, read its verdict, ask once more if it does not parse. */
export async function consultHealer(
  ports: HealerPorts,
  run: RunRef,
  model: { provider: string; model: string; modeId: string },
  input: HealerInput,
): Promise<HealerOutcome> {
  const agentId = await ports.startHealer(run, {
    prompt: buildHealerPrompt(input),
    provider: model.provider,
    model: model.model,
    modeId: model.modeId,
    outputSchema: HEALER_VERDICT_SCHEMA as unknown as Record<string, unknown>,
  });
  const label = `${model.provider}/${model.model}`;
  let answer: { text: string | null; problem: string | null };
  let verdict: HealerVerdict | null;
  try {
    answer = await ports.healerAnswer(agentId);
    verdict = parseHealerVerdict(extractJson(answer.text));
    if (!verdict && !answer.problem) {
      answer = await ports.healerAnswer(
        agentId,
        "Reply with only the JSON object described above, with every field, and nothing else.",
      );
      verdict = parseHealerVerdict(extractJson(answer.text));
    }
  } finally {
    await ports.releaseHealer?.(agentId).catch(() => undefined);
  }
  return {
    agentId,
    model: label,
    verdict,
    problem: verdict ? null : (answer.problem ?? "unreadable"),
  };
}
