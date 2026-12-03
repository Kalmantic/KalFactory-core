import type { AgentRecoveryTurnResult } from "@openkals/protocol/messages";
import {
  getAgentStreamEventTurnId,
  type AgentStreamEvent,
  type AgentProvider,
  type AgentTimelineItem,
} from "./agent-sdk-types.js";
import {
  projectLastLogicalAssistantSegment,
  projectCodexMachineResult,
} from "./assistant-message-projection.js";
import { RECOVERY_TURN_MAX_BYTES } from "./recovery-turn-result.js";

type TerminalResult = Pick<
  AgentRecoveryTurnResult,
  "turnId" | "outcome" | "resultText" | "error"
> & { observedAt: number };
function terminalOutcome(
  event: AgentStreamEvent,
): Pick<TerminalResult, "outcome" | "error"> | null {
  switch (event.type) {
    case "turn_completed":
      return { outcome: "completed", error: null };
    case "turn_failed":
      return { outcome: "failed", error: event.error };
    case "turn_canceled":
      return { outcome: "canceled", error: event.reason };
    default:
      return null;
  }
}
function terminalText(
  provider: AgentProvider,
  timeline: readonly AgentTimelineItem[],
): string | null {
  const segment = projectLastLogicalAssistantSegment(timeline);
  return (provider === "codex" ? projectCodexMachineResult(segment) : segment?.text) ?? null;
}
/** Observe the already admitted stream; never query a provider or infer completion from idle. */
export async function collectRecoveryTurnResult(
  stream: AsyncIterable<AgentStreamEvent>,
  provider: AgentProvider,
  turnId: string | undefined,
  now: () => number = Date.now,
): Promise<TerminalResult | null> {
  const timeline: AgentTimelineItem[] = [];
  let bytes = 0,
    invalid = false;
  let result: TerminalResult | null = null;
  try {
    for await (const event of stream) {
      const eventTurnId = getAgentStreamEventTurnId(event);
      if (
        event.provider !== provider ||
        (eventTurnId !== undefined && eventTurnId !== turnId) ||
        result
      )
        invalid = true;
      if (event.type === "timeline") {
        bytes += Buffer.byteLength(JSON.stringify(event.item));
        if (eventTurnId !== turnId || bytes > RECOVERY_TURN_MAX_BYTES || timeline.length >= 10000) {
          invalid = true;
          timeline.length = 0;
        }
        if (!invalid) timeline.push(event.item);
      }
      const terminal = terminalOutcome(event);
      if (!terminal) continue;
      if (!turnId || eventTurnId !== turnId || invalid) return null;
      result = {
        turnId,
        ...terminal,
        resultText: terminalText(provider, timeline),
        observedAt: now(),
      };
    }
    return invalid ? null : result;
  } catch {
    // A broken stream, including a post-terminal failure, is not a durable result.
    return null;
  }
}
