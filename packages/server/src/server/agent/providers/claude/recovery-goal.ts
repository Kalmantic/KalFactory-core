import { z } from "zod";
import type {
  AgentPersistenceHandle,
  AgentRecoveryGoalObservation,
} from "../../agent-sdk-types.js";

const Count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const Evidence = z
  .object({
    provider: z.literal("claude"),
    state: z.enum(["present", "cleared", "unknown"]),
    objective: z.string().min(1).max(64_000).optional(),
    setAt: Count.optional(),
    iterations: Count.optional(),
    tokensAtStart: Count.optional(),
  })
  .strict();
const Snapshot = z.discriminatedUnion("kind", [
  z
    .object({ version: z.literal(1), sessionId: z.string().min(1), kind: z.literal("none") })
    .strict(),
  z
    .object({
      version: z.literal(1),
      sessionId: z.string().min(1),
      kind: z.literal("not_recorded"),
      evidence: Evidence,
    })
    .strict(),
]);
const GoalValue = z.object({
  condition: z.string().min(1).max(64_000),
  iterations: Count,
  set_at: Count,
  tokens_at_start: Count,
  last_reason: z.string().optional(),
});
type GoalEvidence = z.infer<typeof Evidence>;
function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Native goal baselines are evidence, not remaining tokens or proof that a cleared goal completed. */
export class ClaudeRecoveryGoals {
  private evidence: GoalEvidence | null;
  private sessionId: string | null;
  private epoch = 0;

  constructor(handle?: AgentPersistenceHandle) {
    this.sessionId = handle?.sessionId ?? null;
    const saved = Snapshot.safeParse(handle?.metadata?.claudeRecoveryGoal);
    this.evidence = handle ? { provider: "claude", state: "unknown" } : null;
    // A cached absence is not a fresh native read after a transport/process gap.
    if (
      saved.success &&
      saved.data.sessionId === this.sessionId &&
      saved.data.kind === "not_recorded"
    )
      this.evidence = saved.data.evidence;
  }

  noteCommand(): void {
    this.evidence = { ...this.evidence, provider: "claude", state: "unknown" };
    this.epoch++;
  }

  observe(value: unknown, currentSessionId: string | null): { changed: boolean; consume: boolean } {
    this.bind(currentSessionId);
    const frame = record(value);
    if (!frame) return { changed: false, consume: false };
    const metadata = frame.type === "active_goal";
    // A child's goal is not the parent's goal. Do not let a metadata frame change session identity.
    if (
      frame.parent_tool_use_id != null ||
      (typeof frame.session_id === "string" &&
        currentSessionId !== null &&
        frame.session_id !== currentSessionId)
    )
      return { changed: false, consume: metadata };
    if (!metadata && !this.hasGoalTool(frame)) return { changed: false, consume: false };
    // Goal text can be large; ordinary token deltas must not serialize it.
    const before = JSON.stringify(this.evidence);
    if (metadata) this.observeGoal(frame, currentSessionId);
    else this.noteCommand();
    const changed = before !== JSON.stringify(this.evidence);
    if (changed) this.epoch++;
    return { changed, consume: metadata };
  }

  inspect(currentSessionId: string | null): AgentRecoveryGoalObservation {
    this.bind(currentSessionId);
    return this.evidence
      ? {
          kind: "not_recorded",
          evidence: structuredClone(this.evidence),
          revision: this.revision(currentSessionId),
        }
      : { kind: "none", revision: this.revision(currentSessionId) };
  }

  revision(sessionId: string | null): string {
    return JSON.stringify([sessionId, this.epoch]);
  }

  snapshot(currentSessionId: string): z.infer<typeof Snapshot> {
    const observation = this.inspect(currentSessionId);
    return observation.kind === "none"
      ? { version: 1, sessionId: currentSessionId, kind: "none" }
      : {
          version: 1,
          sessionId: currentSessionId,
          kind: "not_recorded",
          evidence: structuredClone(this.evidence!),
        };
  }

  private bind(sessionId: string | null): void {
    if (!sessionId || sessionId === this.sessionId) return;
    if (this.sessionId !== null) this.noteCommand();
    this.sessionId = sessionId;
  }

  private observeGoal(frame: Record<string, unknown>, sessionId: string | null): void {
    if (!sessionId || frame.session_id !== sessionId) {
      this.noteCommand();
      return;
    }
    if (frame.value === null) {
      if (this.evidence) this.evidence = { ...this.evidence, state: "cleared" };
      return;
    }
    const goal = GoalValue.safeParse(frame.value);
    if (!goal.success) {
      this.noteCommand();
      return;
    }
    this.evidence = {
      provider: "claude",
      state: "present",
      objective: goal.data.condition,
      iterations: goal.data.iterations,
      setAt: goal.data.set_at,
      tokensAtStart: goal.data.tokens_at_start,
    };
  }

  private hasGoalTool(frame: Record<string, unknown>): boolean {
    const message = record(frame.message);
    const event = record(frame.event);
    let content: unknown[] = [];
    if (frame.type === "assistant" && Array.isArray(message?.content)) content = message.content;
    else if (frame.type === "stream_event" && event?.type === "content_block_start")
      content = [event.content_block];
    return content.some((value) => {
      const block = record(value);
      return block?.type === "tool_use" && (block.name === "SetGoal" || block.name === "PauseGoal");
    });
  }
}
