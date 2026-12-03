import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";

const ThreadIdentitySchema = z.object({
  id: z.string(),
  status: z.object({ type: z.enum(["active", "idle", "notLoaded", "systemError"]) }),
});
const ThreadSchema = z.object({
  thread: ThreadIdentitySchema.extend({
    turns: z.array(
      z.object({
        id: z.string(),
        status: z.enum(["inProgress", "completed", "interrupted", "failed"]),
      }),
    ),
  }),
});

export async function readFactoryCodexGoalThread(input: {
  threadId: string;
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
  admission(): void;
}): Promise<
  z.infer<typeof ThreadIdentitySchema> & {
    turns: z.infer<typeof ThreadSchema>["thread"]["turns"] | null;
  }
> {
  input.admission();
  let thread: z.infer<typeof ThreadIdentitySchema> & {
    turns: z.infer<typeof ThreadSchema>["thread"]["turns"] | null;
  };
  try {
    thread = ThreadSchema.parse(
      await input.request("thread/read", { threadId: input.threadId, includeTurns: true }),
    ).thread;
  } catch (error) {
    // COMPAT(codexNativeTurnListing): 0.169's native backend can reject list_turns, even for an empty thread. Remove after 2027-05-20 when that backend implements turn listing.
    if (
      !(error instanceof Error) ||
      !("code" in error) ||
      error.code !== -32601 ||
      error.message !== "list_turns is not supported yet"
    )
      throw error;
    input.admission();
    const response = z
      .object({
        thread: ThreadIdentitySchema.extend({
          turns: z.array(z.object({ status: z.string() })).optional(),
        }),
      })
      .parse(await input.request("thread/read", { threadId: input.threadId, includeTurns: false }));
    if (response.thread.turns?.some((turn) => turn.status === "inProgress"))
      throw new Error("Native goal activity contradicts its idle acknowledgement", {
        cause: error,
      });
    // Keep unavailable turn identities distinct from a recorded empty list.
    thread = { ...response.thread, turns: null };
  }
  input.admission();
  if (thread.id !== input.threadId) throw new Error("Native goal returned a different thread");
  return thread;
}

/** Native goal continuation can be queued before its preceding turn completes.
 * Session-local turn fields can briefly be empty while that next turn starts. */
export async function stopFactoryCodexGoalTurns(input: {
  threadId: string;
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
  admission(): void;
}): Promise<void> {
  const deadline = Date.now() + 15_000;
  let idleSince: number | null = null;
  const read = () => readFactoryCodexGoalThread(input);
  const interrupt = async (turnId: string) => {
    input.admission();
    try {
      await input.request("turn/interrupt", { threadId: input.threadId, turnId });
    } catch (error) {
      // A completion can win the interrupt race. Reconcile that exact turn;
      // an acknowledgement alone never proves the next queued turn stopped.
      const after = await read();
      if (
        after.turns === null
          ? after.status.type !== "idle"
          : after.turns.some((turn) => turn.id === turnId && turn.status === "inProgress")
      )
        throw error;
    }
  };
  do {
    const thread = await read();
    const running = thread.turns?.filter((turn) => turn.status === "inProgress") ?? [];
    if (thread.status.type === "idle" && running.length === 0) {
      if (idleSince !== null && Date.now() - idleSince >= 100) return;
      idleSince ??= Date.now();
    } else if (thread.status.type === "active") {
      if (thread.turns === null)
        throw new Error("Native goal is active but its turn identities are not recorded");
      idleSince = null;
      for (const turn of running) await interrupt(turn.id);
    } else throw new Error("Native goal thread is unavailable or has inconsistent activity");
    await delay(50);
  } while (Date.now() < deadline);
  throw new Error("Native goal still has active or queued work after interruption");
}
