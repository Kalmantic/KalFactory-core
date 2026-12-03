import type { AgentRecoveryGoalObservation } from "../../agent-sdk-types.js";
import { inspectCodexRecoveryGoal } from "./recovery-goal.js";
import { stopFactoryCodexGoalTurns } from "./factory-goal-turns.js";

/** Disconnecting a transport does not pause a persisted autonomous goal. */
export async function settleCodexGoalForClose(input: {
  threadId: string;
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
  admission(): void;
  observedOriginal?(observation: AgentRecoveryGoalObservation): void;
}): Promise<AgentRecoveryGoalObservation> {
  const inspect = async () => {
    input.admission();
    const observation = await inspectCodexRecoveryGoal({ enabled: true, ...input });
    input.admission();
    if (observation.kind === "not_recorded")
      throw new Error("Native goal shutdown state: not recorded");
    return observation;
  };
  const original = await inspect();
  input.observedOriginal?.(original);
  if (
    original.kind === "recorded" &&
    (original.goal.status === "active" || original.goal.status === "usage_limited")
  ) {
    input.admission();
    await input.request("thread/goal/set", { threadId: input.threadId, status: "paused" });
    input.admission();
  }
  await stopFactoryCodexGoalTurns(input);
  const settled = await inspect();
  if (original.kind === "none" && settled.kind === "none") return settled;
  if (
    original.kind !== "recorded" ||
    settled.kind !== "recorded" ||
    settled.goal.sessionId !== original.goal.sessionId ||
    settled.goal.objective !== original.goal.objective ||
    settled.goal.createdAt !== original.goal.createdAt ||
    settled.goal.tokenBudget !== original.goal.tokenBudget ||
    settled.goal.tokensUsed < original.goal.tokensUsed ||
    settled.goal.timeUsedSeconds < original.goal.timeUsedSeconds ||
    settled.goal.updatedAt < original.goal.updatedAt ||
    !["paused", "blocked", "budget_limited", "completed"].includes(settled.goal.status)
  ) {
    throw new Error(
      "Native goal shutdown is unconfirmed; its identity, budget or scheduling state changed",
    );
  }
  return settled;
}
