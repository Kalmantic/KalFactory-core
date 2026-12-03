import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type {
  AgentRecoveryGoalObservation,
  AgentRecoveryNativeResult,
} from "../../agent-sdk-types.js";
import { RECOVERY_TURN_MAX_BYTES } from "../../recovery-turn-result.js";
import { inspectCodexRecoveryGoal } from "./recovery-goal.js";
import type { CodexRecoveryTurn } from "./recovery-turn-identity.js";

const Entry = z.object({ type: z.string(), payload: z.record(z.string(), z.unknown()) });
const Start = z.object({
  timestamp: z.iso.datetime(),
  payload: z.object({
    type: z.literal("task_started"),
    turn_id: z.string(),
    turn_attribution: z.object({ turn_id: z.string(), turn_trigger: z.literal("goal") }),
  }),
});
const Answer = z.object({
  metadata: z.object({
    retained_source: z.object({
      complete: z.literal(true),
      id: z.object({ turn_id: z.string() }),
    }),
  }),
  payload: z.object({
    type: z.literal("message"),
    role: z.literal("assistant"),
    status: z.literal("completed"),
    phase: z.literal("final_answer"),
    content: z.array(z.object({ type: z.literal("output_text"), text: z.string() })).min(1),
    internal_chat_message_metadata_passthrough: z.object({ turn_id: z.string() }),
  }),
});
const Complete = z.object({
  timestamp: z.iso.datetime(),
  payload: z.object({
    type: z.literal("task_complete"),
    turn_id: z.string(),
    root_turn_id: z.string(),
    completed_at: z.number().int().nonnegative(),
    last_agent_message: z.string(),
  }),
});
const Thread = z.object({
  thread: z.object({
    id: z.string(),
    path: z.string(),
    status: z.object({ type: z.enum(["idle", "notLoaded"]) }),
  }),
});
interface RolloutResult extends AgentRecoveryNativeResult {
  signature: string;
}

function startedTime(raw: unknown, identity: CodexRecoveryTurn): number | null {
  const start = Start.safeParse(raw);
  if (!start.success || start.data.payload.turn_id !== identity.nativeTurnId) return null;
  if (start.data.payload.turn_attribution.turn_id !== identity.nativeTurnId)
    throw Error("Native goal attribution changed");
  return Date.parse(start.data.timestamp);
}

function completedResult(input: {
  raw: unknown;
  identity: CodexRecoveryTurn;
  startedAt: number;
  answer: string | null;
  previous: AgentRecoveryNativeResult | null;
}): AgentRecoveryNativeResult {
  const complete = Complete.parse(input.raw),
    observedAt = Date.parse(complete.timestamp);
  if (
    input.previous ||
    input.answer === null ||
    complete.payload.turn_id !== input.identity.nativeTurnId ||
    complete.payload.root_turn_id !== input.identity.nativeTurnId ||
    complete.payload.last_agent_message !== input.answer ||
    Math.floor(observedAt / 1000) !== complete.payload.completed_at ||
    observedAt < input.startedAt ||
    input.identity.closedAt === undefined ||
    observedAt > input.identity.closedAt ||
    Buffer.byteLength(input.answer) > RECOVERY_TURN_MAX_BYTES
  )
    throw Error("The exact native final answer and completion time are not recorded");
  return { resultText: input.answer, observedAt };
}

function resultFromLines(
  lines: readonly string[],
  identity: CodexRecoveryTurn,
): AgentRecoveryNativeResult {
  let startedAt: number | null = null,
    answer: string | null = null,
    result: AgentRecoveryNativeResult | null = null;
  for (const line of lines) {
    if (!line) continue;
    const raw: unknown = JSON.parse(line),
      entry = Entry.parse(raw);
    if (entry.type === "event_msg" && entry.payload.type === "task_started") {
      if (startedAt !== null) throw Error("The native rollout has newer or duplicate work");
      startedAt = startedTime(raw, identity);
    }
    if (startedAt === null) continue;
    if (
      entry.type === "event_msg" &&
      ["error", "turn_aborted"].includes(String(entry.payload.type))
    )
      throw Error("The native turn did not establish a successful result");
    if (entry.type === "response_item" && entry.payload.role === "assistant") {
      if (result) throw Error("New native output followed the recorded completion");
      if (entry.payload.phase !== "final_answer") continue;
      const message = Answer.parse(raw);
      if (
        message.payload.internal_chat_message_metadata_passthrough.turn_id !==
          identity.nativeTurnId ||
        message.metadata.retained_source.id.turn_id !== identity.nativeTurnId
      )
        throw Error("The native final answer belongs to another turn");
      if (answer !== null) throw Error("The native turn has conflicting final answers");
      answer = message.payload.content.map((part) => part.text).join("");
    }
    if (entry.type !== "event_msg" || entry.payload.type !== "task_complete") continue;
    result = completedResult({ raw, identity, startedAt, answer, previous: result });
  }
  if (!result) throw Error("The exact native completion is not recorded in the bounded rollout");
  return result;
}

// COMPAT(codexNativeResultRead): added after v2.6.27; native 0.169 lacks turn listing.
// Remove after 2027-05-20 when its API supplies an equivalent exact terminal receipt.
async function readRolloutResult(
  file: string,
  identity: CodexRecoveryTurn,
): Promise<RolloutResult> {
  const handle = await open(file, "r");
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw Error("The native rollout is unavailable");
    const head = Buffer.alloc(Math.min(stat.size, 64 * 1024)),
      tail = Buffer.alloc(Math.min(stat.size, 2 * RECOVERY_TURN_MAX_BYTES));
    const first = await handle.read(head, 0, head.length, 0),
      last = await handle.read(tail, 0, tail.length, stat.size - tail.length);
    if (first.bytesRead !== head.length || last.bytesRead !== tail.length)
      throw Error("The native rollout changed during inspection");
    const metadata = z
      .object({ type: z.literal("session_meta"), payload: z.object({ id: z.string() }) })
      .parse(JSON.parse(head.toString("utf8").split("\n")[0]));
    if (metadata.payload.id !== identity.threadId)
      throw Error("The native rollout belongs to another thread");
    const text = tail.toString("utf8");
    if (!text.endsWith("\n")) throw Error("The native rollout has an unfinished write");
    const lines = text.split("\n");
    if (stat.size > tail.length) lines.shift();
    const result = resultFromLines(lines, identity),
      after = await handle.stat();
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs)
      throw Error("The native rollout changed during inspection");
    const signature = createHash("sha256")
      .update(JSON.stringify([stat.dev, stat.ino, stat.size, stat.mtimeMs]))
      .update(head)
      .update(tail)
      .digest("hex");
    return { ...result, signature };
  } finally {
    await handle.close();
  }
}

/** Retains existing output only. No conversation load, goal write, interrupt or model request. */
export async function readStoppedRecoveryResult(input: {
  identity: CodexRecoveryTurn;
  expected: AgentRecoveryGoalObservation;
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
  admission(): Promise<void>;
}): Promise<AgentRecoveryNativeResult> {
  if (
    input.expected.kind !== "recorded" ||
    !["paused", "completed"].includes(input.expected.goal.status) ||
    input.expected.goal.sessionId !== input.identity.threadId ||
    input.identity.closedAt === undefined
  )
    throw Error("The exact stopped native recovery goal is not recorded");
  const request = async (method: string, params: Record<string, unknown>) => {
    await input.admission();
    const result = await input.request(method, params);
    await input.admission();
    return result;
  };
  const inspect = async () => {
    const goal = await inspectCodexRecoveryGoal({
      enabled: true,
      threadId: input.identity.threadId,
      request,
    });
    if (!isDeepStrictEqual(goal, input.expected)) throw Error("The stopped native goal changed");
    const { thread } = Thread.parse(
      await request("thread/read", { threadId: input.identity.threadId, includeTurns: false }),
    );
    if (thread.id !== input.identity.threadId || !isAbsolute(thread.path))
      throw Error("The stopped native thread is not recorded");
    const result = await readRolloutResult(thread.path, input.identity);
    await input.admission();
    return result;
  };
  const before = await inspect(),
    after = await inspect();
  if (!isDeepStrictEqual(before, after)) throw Error("The native result changed during inspection");
  return { resultText: after.resultText, observedAt: after.observedAt };
}
