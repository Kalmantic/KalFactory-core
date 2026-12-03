import { isDeepStrictEqual } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import type { AgentRecoveryGoalObservation } from "../../agent-sdk-types.js";
import { inspectCodexRecoveryGoal } from "./recovery-goal.js";
import { readFactoryCodexGoalThread } from "./factory-goal-turns.js";

type NativeGoal = Extract<AgentRecoveryGoalObservation, { kind: "recorded" }>["goal"];

function requireSameStoppedGoal(
  observation: AgentRecoveryGoalObservation,
  expected: NativeGoal,
): Extract<AgentRecoveryGoalObservation, { kind: "recorded" }> {
  if (
    expected.status !== "paused" ||
    observation.kind !== "recorded" ||
    !["paused", "completed"].includes(observation.goal.status) ||
    observation.goal.updatedAt < expected.updatedAt ||
    !isDeepStrictEqual(
      { ...observation.goal, status: "paused", updatedAt: expected.updatedAt },
      expected,
    )
  )
    throw Error("The stopped native goal changed; its completion was withheld");
  return observation;
}

/** Completes existing output only. Never activates a goal, interrupts a turn or sends a prompt. */
export async function completeStoppedRecoveryGoal(input: {
  threadId: string;
  expected: NativeGoal;
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
  admission(): Promise<void>;
}): Promise<AgentRecoveryGoalObservation> {
  const request = async (method: string, params: Record<string, unknown>) => {
    await input.admission();
    const result = await input.request(method, params);
    await input.admission();
    return result;
  };
  const inspect = async () =>
    requireSameStoppedGoal(
      await inspectCodexRecoveryGoal({ enabled: true, threadId: input.threadId, request }),
      input.expected,
    );
  await inspect();
  // notLoaded describes this control transport. The caller separately requires
  // the original owner's confirmed shutdown; this read cannot establish it.
  const confirmIdle = async () => {
    for (let count = 0; count < 2; count++) {
      const thread = await readFactoryCodexGoalThread({
        threadId: input.threadId,
        request,
        admission: () => {},
      });
      if (
        thread.id !== input.threadId ||
        !["idle", "notLoaded"].includes(thread.status.type) ||
        (thread.status.type === "notLoaded" && thread.turns === null) ||
        thread.turns?.some((turn) => turn.status === "inProgress")
      )
        throw Error(
          "The stopped native goal has new or unconfirmed work; its completion was withheld",
        );
      if (count === 0) await delay(100);
    }
  };
  await confirmIdle();
  const current = await inspect();
  if (current.goal.status === "paused") {
    try {
      await request("thread/goal/set", {
        threadId: input.threadId,
        status: "complete",
        origin: "automatic",
      });
    } catch (error) {
      // A missing ACK permits another read, never another completion write.
      const reconciled = await inspect();
      if (reconciled.goal.status !== "completed") throw error;
    }
  }
  const completed = await inspect();
  if (completed.goal.status !== "completed")
    throw Error("The stopped native goal completion was not acknowledged");
  await confirmIdle();
  return completed;
}
