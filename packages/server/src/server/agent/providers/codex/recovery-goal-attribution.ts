import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";

const ThreadPath = z.object({ thread: z.object({ id: z.string(), path: z.string() }) });
const Identity = z.object({
  type: z.literal("session_meta"),
  payload: z.object({ id: z.string() }),
});
const GoalTurn = z.object({
  type: z.literal("event_msg"),
  payload: z.object({
    type: z.literal("task_started"),
    turn_id: z.string(),
    turn_attribution: z.object({ turn_id: z.string(), turn_trigger: z.string() }),
  }),
});

async function readAttribution(
  file: string,
  threadId: string,
  turnId: string,
): Promise<"goal" | "other" | "missing"> {
  const handle = await open(file, "r");
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return "missing";
    const size = Math.min(stat.size, 64 * 1024),
      head = Buffer.alloc(size),
      tail = Buffer.alloc(size);
    await handle.read(head, 0, size, 0);
    await handle.read(tail, 0, size, Math.max(0, stat.size - size));
    const first = head.toString("utf8").split("\n")[0];
    let identity: unknown;
    try {
      identity = JSON.parse(first);
    } catch {
      return "missing";
    }
    const parsed = Identity.safeParse(identity);
    if (!parsed.success || parsed.data.payload.id !== threadId) return "missing";
    for (const line of tail.toString("utf8").split("\n")) {
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        continue;
      }
      const event = GoalTurn.safeParse(value);
      if (event.success && event.data.payload.turn_id === turnId) {
        const attribution = event.data.payload.turn_attribution;
        return attribution.turn_id === turnId && attribution.turn_trigger === "goal"
          ? "goal"
          : "other";
      }
    }
    return "missing";
  } finally {
    await handle.close();
  }
}

// COMPAT(codexGoalTurnAttribution): 0.169 omits this provenance from v2 notifications;
// remove after 2027-05-20 when the native notification supplies an equivalent receipt.
export async function confirmRecoveryGoalAttribution(input: {
  threadId: string;
  turnId: string;
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
  admission(): void;
}): Promise<boolean> {
  input.admission();
  const response = ThreadPath.safeParse(
    await input.request("thread/read", { threadId: input.threadId, includeTurns: false }),
  );
  input.admission();
  if (
    !response.success ||
    response.data.thread.id !== input.threadId ||
    !isAbsolute(response.data.thread.path)
  )
    return false;
  const deadline = Date.now() + 2000;
  do {
    input.admission();
    let outcome: "goal" | "other" | "missing";
    try {
      outcome = await readAttribution(response.data.thread.path, input.threadId, input.turnId);
    } catch {
      return false;
    }
    input.admission();
    if (outcome !== "missing") return outcome === "goal";
    await delay(25);
  } while (Date.now() < deadline);
  return false;
}
