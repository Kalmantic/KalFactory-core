import type { AgentMessageAuthor } from "@openkals/protocol/multiplayer/message-author";
import type { ManagedAgent } from "./agent-manager.js";

export function agentMessageAuthor(
  agent: Pick<ManagedAgent, "id" | "config"> | null,
): AgentMessageAuthor {
  if (!agent) return { kind: "device", label: "MCP client" };
  return { kind: "agent", agentId: agent.id, label: agent.config.title?.trim() || agent.id };
}
