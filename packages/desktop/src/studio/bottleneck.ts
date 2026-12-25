export interface StageClock {
  stage: string;
  startedAt: number;
  elapsedMs: number;
}

export interface Bottleneck {
  line: string;
  stage: string;
  elapsedMs: number;
  stages: StageClock[];
}

const clocks = new Map<string, StageClock[]>();
const modelSamples: number[] = [];

export function markStage(runId: string, stage: string, now = Date.now()): void {
  const list = clocks.get(runId) ?? [];
  const current = list.at(-1);
  if (current && current.stage === stage) return;
  if (current) current.elapsedMs = now - current.startedAt;
  list.push({ stage, startedAt: now, elapsedMs: 0 });
  clocks.set(runId, list);
}

export function noteModelMs(ms: number): void {
  modelSamples.push(ms);
  if (modelSamples.length > 8) modelSamples.shift();
}

function averageModelMs(): number | null {
  if (modelSamples.length === 0) return null;
  const total = modelSamples.reduce((sum, value) => sum + value, 0);
  return Math.round(total / modelSamples.length);
}

function seconds(ms: number): string {
  const total = Math.max(1, Math.round(ms / 1000));
  if (total < 60) return `${total}s`;
  return `${Math.round(total / 60)}m`;
}

/** One plain sentence for the current hold-up, plus elapsed time on each stage. */
export function readBottleneck(
  runId: string,
  input: {
    checkpoint: string | null;
    stage: string;
    error: string | null;
    now?: number;
    since?: number;
    /** Clone waits are about the site. A leftover app crash must not rename them. */
    ignoreLogHold?: boolean;
  },
): Bottleneck {
  const now = input.now ?? Date.now();
  // A restarted desktop has no clock yet. Start from when the run was last saved.
  if (!clocks.has(runId) && input.since)
    markStage(runId, input.checkpoint ?? input.stage, input.since);
  markStage(runId, input.checkpoint ?? input.stage, now);
  const stages = (clocks.get(runId) ?? []).map((item) => ({
    stage: item.stage,
    startedAt: item.startedAt,
    elapsedMs: item.elapsedMs || now - item.startedAt,
  }));
  const current = stages.at(-1);
  const elapsedMs = current?.elapsedMs ?? 0;
  return {
    line: holdLine(input, elapsedMs),
    stage: input.checkpoint ?? input.stage,
    elapsedMs,
    stages,
  };
}

let logHold: string | null = null;

/** The log watch names the hold-up when a run error is still open. */
export function setLogHold(line: string | null): void {
  logHold = line;
}

function holdLine(
  input: {
    checkpoint: string | null;
    stage: string;
    error: string | null;
    ignoreLogHold?: boolean;
  },
  elapsedMs: number,
): string {
  const elapsed = seconds(elapsedMs || 1000);
  if (logHold && !input.ignoreLogHold) return logHold;
  if (input.checkpoint === "blocked") return `Waiting on you: captcha · ${elapsed}`;
  if (input.checkpoint === "login") return `Waiting on you: sign-in · ${elapsed}`;
  if (input.checkpoint === "design") return `Waiting on you: pick a direction · ${elapsed}`;
  const modelMs = averageModelMs();
  // A clone wait is about this site. A leftover slow model sample must not rename it.
  if (!input.ignoreLogHold && modelMs !== null && modelMs >= 20_000) {
    return `Slow: model responses averaging ${Math.round(modelMs / 1000)}s`;
  }
  if (input.error) return `Stopped · ${elapsed}`;
  return `Working: ${input.stage} · ${elapsed}`;
}
