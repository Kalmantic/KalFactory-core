import { z } from "zod";
import type { AgentRecoveryGoalObservation } from "../../agent-sdk-types.js";

const Count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const NativeGoalSchema = z.object({
  threadId: z.string().min(1),
  objective: z.string().min(1).max(64_000),
  status: z.enum(["active", "paused", "blocked", "usageLimited", "budgetLimited", "complete"]),
  tokenBudget: Count.nullable(),
  tokensUsed: Count,
  timeUsedSeconds: Count,
  createdAt: Count,
  updatedAt: Count,
});
/** Inspect the existing transport only. Recovery inspection must never resume a native session. */
export async function inspectCodexRecoveryGoal(input: {
  enabled: boolean;
  threadId: string | null;
  request?: (method: string, params: Record<string, unknown>) => Promise<unknown>;
}): Promise<AgentRecoveryGoalObservation> {
  if (!input.enabled || !input.threadId) return { kind: "none" };
  if (!input.request) return { kind: "not_recorded" };
  try {
    const raw = await input.request("thread/goal/get", { threadId: input.threadId });
    const result = z.object({ goal: NativeGoalSchema.nullable() }).safeParse(raw);
    if (!result.success) return { kind: "not_recorded" };
    if (result.data.goal === null) return { kind: "none" };
    if (result.data.goal.threadId !== input.threadId) return { kind: "not_recorded" };
    const { threadId, status, ...goal } = result.data.goal;
    const normalized = {
      active: "active",
      paused: "paused",
      blocked: "blocked",
      usageLimited: "usage_limited",
      budgetLimited: "budget_limited",
      complete: "completed",
    } as const;
    return { kind: "recorded", goal: { ...goal, sessionId: threadId, status: normalized[status] } };
  } catch {
    return { kind: "not_recorded" };
  }
}
