import { z } from "zod";
import type {
  AgentRecoveryGoalObservation,
  FactorySessionGoalState,
  FactoryRecoveryStopInput,
} from "../../agent-sdk-types.js";
import type { PiFactorySessionGoal } from "./options.js";
import type { NativeGoalRecoveryStopReceipt } from "../../native-goal-recovery.js";

interface FactoryRecoveryStopEvidence {
  input: FactoryRecoveryStopInput;
  before: Extract<AgentRecoveryGoalObservation, { kind: "recorded" }>;
  after: AgentRecoveryGoalObservation;
  paused: FactorySessionGoalState;
}
export function piFactoryRecoveryStopReceipt({
  input,
  before,
  after,
  paused,
}: FactoryRecoveryStopEvidence): NativeGoalRecoveryStopReceipt {
  if (
    after.kind !== "recorded" ||
    after.goal.status !== "paused" ||
    paused.revision !== input.expectedRevision + 1 ||
    after.goal.sessionId !== before.goal.sessionId ||
    after.goal.objective !== before.goal.objective ||
    after.goal.createdAt !== before.goal.createdAt ||
    after.goal.tokenBudget !== before.goal.tokenBudget ||
    after.goal.updatedAt < before.goal.updatedAt ||
    after.goal.tokensUsed < before.goal.tokensUsed ||
    after.goal.timeUsedSeconds < before.goal.timeUsedSeconds
  )
    throw new Error("Final Factory Pi goal usage and pause were not confirmed.");
  return { version: 1, revisionBefore: input.recoveryRevision, before, after };
}

const Count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const Evidence = z
  .object({
    kind: z.literal("recorded"),
    version: z.literal(1),
    createdAtMs: Count,
    updatedAtMs: Count,
    tokensUsed: Count,
    runtimeMs: Count,
  })
  .strict()
  .refine(
    (value) =>
      value.updatedAtMs >= value.createdAtMs &&
      value.runtimeMs <= value.updatedAtMs - value.createdAtMs,
  );

/** Version 1's first-party goal extension has no native token limit. Owner limits remain separate. */
export function piFactoryRecoveryObservation(
  goal: PiFactorySessionGoal,
  state: FactorySessionGoalState,
  raw: unknown,
  revision: string,
): AgentRecoveryGoalObservation {
  const evidence = Evidence.safeParse(raw);
  const matched =
    state.goalId === goal.goalId &&
    state.generation === goal.generation &&
    state.objectiveDigest === goal.objectiveDigest &&
    Boolean(state.sessionId);
  if (!evidence.success || !matched) {
    return {
      kind: "not_recorded",
      revision,
      evidence: {
        provider: "pi",
        state: matched ? "present" : "unknown",
        objective: goal.objective,
      },
    };
  }
  const value = evidence.data;
  return {
    kind: "recorded",
    revision,
    goal: {
      sessionId: state.sessionId,
      objective: goal.objective,
      status: state.status,
      tokenBudget: null,
      tokensUsed: value.tokensUsed,
      timeUsedSeconds: Math.floor(value.runtimeMs / 1000),
      createdAt: Math.floor(value.createdAtMs / 1000),
      updatedAt: Math.floor(value.updatedAtMs / 1000),
    },
  };
}

/** Embedded into the generated first-party extension; all counters come from this native branch. */
export const PI_FACTORY_RECOVERY_SOURCE = String.raw`
const runtimeEntryType = "openkals-factory-goal-runtime.v1";
const recoveryCount = value => Number.isSafeInteger(value) && value >= 0;
function readGoalRuntime(ctx) {
  const entries = ctx.sessionManager.getBranch();
  const first = entries.findIndex(entry => entry.type === "custom" && entry.customType === entryType);
  if (first < 0) return null;
  const createdAtMs = Date.parse(entries[first].timestamp);
  if (!recoveryCount(createdAtMs)) return null;
  let updatedAtMs=createdAtMs, runtimeMs=0, tokensUsed=0, sequence=0, active=null, measuredUsage=false, complete=true;
  for (const entry of entries.slice(first+1)) {
    const timestamp = Date.parse(entry.timestamp);
    if (!recoveryCount(timestamp) || timestamp < createdAtMs) return null;
    const previousAtMs=updatedAtMs;
    updatedAtMs = Math.max(updatedAtMs,timestamp);
    if (entry.type === "compaction" || entry.type === "branch_summary") complete=false;
    if (entry.type === "custom" && entry.customType === runtimeEntryType) {
      const value=entry.data;
      if (!value || value.version !== 1 || value.goalId !== expected.goalId || value.generation !== expected.generation ||
          !recoveryCount(value.sequence) || !recoveryCount(value.startedAtMs) || value.startedAtMs < createdAtMs) return null;
      if (value.phase === "started") {
        if (active || value.sequence !== sequence+1 || value.startedAtMs < previousAtMs) return null;
        active=value; measuredUsage=false;
      } else if (value.phase === "settled") {
        if (!active || value.sequence !== active.sequence || value.startedAtMs !== active.startedAtMs ||
            !recoveryCount(value.endedAtMs) || value.endedAtMs < value.startedAtMs) return null;
        runtimeMs += value.endedAtMs-value.startedAtMs;
        if (!recoveryCount(runtimeMs)) return null;
        if (!measuredUsage) complete=false;
        updatedAtMs=Math.max(updatedAtMs,value.endedAtMs);
        sequence=value.sequence; active=null;
      } else return null;
    }
    if (entry.type === "message" && ["user","toolResult"].includes(entry.message?.role) && !active) complete=false;
    if ((entry.type === "message" && entry.message?.role === "assistant") || entry.type === "usage") {
      const usage=entry.type === "usage" ? entry.usage : entry.message.usage;
      if (!active || !usage || ![usage.input,usage.output,usage.cacheRead,usage.cacheWrite,usage.totalTokens].every(recoveryCount) ||
          usage.totalTokens !== usage.input+usage.output+usage.cacheRead+usage.cacheWrite) { complete=false; continue; }
      // Pi initializes assistant usage to zero even when the backend never reports it.
      if (entry.type === "message" && usage.totalTokens === 0) { complete=false; continue; }
      tokensUsed += usage.totalTokens;
      if (!recoveryCount(tokensUsed)) return null;
      measuredUsage=true;
    }
  }
  return {createdAtMs,updatedAtMs,runtimeMs,tokensUsed,sequence,active,complete};
}
function recoveryRuntimeEntry(value) {
  return {version:1,goalId:expected.goalId,generation:expected.generation,...value};
}
function recordGoalRuntimeStart(pi,ctx) {
  const state=readGoalRuntime(ctx), startedAtMs=Date.now();
  if (!state) return;
  if (state.active || !recoveryCount(startedAtMs) || startedAtMs < state.updatedAtMs) {
    pi.appendEntry(runtimeEntryType,recoveryRuntimeEntry({phase:"invalid",sequence:state.sequence+1,startedAtMs})); return;
  }
  pi.appendEntry(runtimeEntryType,recoveryRuntimeEntry({phase:"started",sequence:state.sequence+1,startedAtMs}));
}
function recordGoalRuntimeEnd(pi,ctx) {
  const state=readGoalRuntime(ctx);
  if (!state?.active) return;
  pi.appendEntry(runtimeEntryType,recoveryRuntimeEntry({phase:"settled",sequence:state.active.sequence,startedAtMs:state.active.startedAtMs,endedAtMs:Date.now()}));
}
function describeGoalRecovery(ctx) {
  const state=readGoalRuntime(ctx);
  if (!state || !state.complete || state.active || state.runtimeMs > state.updatedAtMs-state.createdAtMs) return {kind:"not_recorded"};
  return {kind:"recorded",version:1,createdAtMs:state.createdAtMs,updatedAtMs:state.updatedAtMs,tokensUsed:state.tokensUsed,runtimeMs:state.runtimeMs};
}
`;
