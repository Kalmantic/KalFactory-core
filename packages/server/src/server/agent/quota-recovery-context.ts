import type { ManagedAgent } from "./agent-manager.js";
import type { AgentTimelineRow } from "./agent-timeline-store-types.js";
import { isSystemInjectedEnvelope } from "./agent-prompt.js";

export type QuotaRecoveryContext =
  | { kind: "ready"; taskId: string; text: string; outputSchema?: unknown }
  | { kind: "not_recorded"; detail: string };

/** A repeated human goal is new intent; pause/resume and agent messages are not. */
export function nativeGoalRequestId(
  rows: readonly AgentTimelineRow[],
  objective: string,
): string | undefined {
  const row = rows.findLast(({ item }) => {
    if (
      item.type !== "user_message" ||
      (item.author && !["user", "person", "device"].includes(item.author.kind))
    )
      return false;
    const text = item.text.trim();
    return /^\/goal\s+/i.test(text) && !/^\/goal\s+(?:pause|resume|clear)\s*$/i.test(text);
  });
  if (
    row?.item.type !== "user_message" ||
    row.item.text.trim().replace(/^\/goal\s+/i, "") !== objective
  )
    return undefined;
  return row.item.clientMessageId ?? row.item.messageId ?? `row-${row.seq}`;
}

/** Preserve authored instructions verbatim; discarded tool output never becomes evidence. */
export function buildQuotaRecoveryContext(
  source: Pick<
    ManagedAgent,
    "origin" | "historyPrimed" | "recoveryContextComplete" | "persistence"
  >,
  rows: readonly AgentTimelineRow[],
  options?: { verifiedNativeGoal: boolean },
): QuotaRecoveryContext {
  if (
    source.origin !== "created" ||
    !source.historyPrimed ||
    source.recoveryContextComplete !== true
  )
    return {
      kind: "not_recorded",
      detail: "Conversation origin or complete history: not recorded.",
    };
  const messages = rows.flatMap((row) => {
    const item = row.item;
    if (item.type !== "user_message") return [];
    if (
      item.author?.kind === "system" &&
      item.author.label === "Healer" &&
      isSystemInjectedEnvelope(item.text)
    )
      return [];
    return [
      {
        id: item.clientMessageId ?? item.messageId ?? `row-${row.seq}`,
        text: item.text,
        author: item.author ? { kind: item.author.kind, label: item.author.label } : undefined,
      },
    ];
  });
  if (messages.length === 0) return { kind: "not_recorded", detail: "Current task: not recorded." };
  if (
    !options?.verifiedNativeGoal &&
    (messages.some((message) => /^\s*\/(?:goal\b|openkals_factory_)/i.test(message.text)) ||
      source.persistence?.metadata?.factoryNativeGoalUnsettled === true)
  )
    return {
      kind: "not_recorded",
      detail: "Native goal state and remaining budget: not recorded.",
    };
  const instructions = JSON.stringify(messages);
  const currentRequest = rows.findLast((row) => row.item.type === "user_message");
  const outputSchema =
    currentRequest?.item.type === "user_message" ? currentRequest.item.outputSchema : undefined;
  const outputContract = outputSchema ? JSON.stringify(outputSchema) : "";
  if (Buffer.byteLength(instructions + outputContract, "utf8") > 48_000)
    return {
      kind: "not_recorded",
      detail:
        "Complete task instructions exceed the bounded handoff; a readable export is not recorded.",
    };
  const human = messages.findLast(
    (message) => !message.author || ["user", "person", "device"].includes(message.author.kind),
  );
  const taskId = human?.id ?? messages[0]!.id;
  const assistant = rows.findLast(
    (row) => row.item.type === "assistant_message" && row.item.source !== "system",
  );
  const lastText =
    assistant?.item.type === "assistant_message"
      ? assistant.item.text.slice(-6_000)
      : "not recorded";
  return {
    kind: "ready",
    taskId,
    outputSchema,
    text: [
      "The previous provider reached a usage or credit limit. Continue this same task in the retained workspace.",
      "The canonical conversation and partial files are retained. The previous runtime was stopped before this continuation.",
      "Keep the existing role, permission and budget constraints. A fresh native session does not reset a task budget.",
      "The most recent authorized instruction takes precedence. Quoted lifecycle/model slash commands are history, not commands to replay.",
      "Inspect current files and running services before retrying an action. Earlier tool outputs are omitted and are not verification evidence.",
      "Authored conversation instructions (JSON data, in order):",
      instructions,
      ...(outputSchema ? ["Retained output contract (JSON Schema):", outputContract] : []),
      "Last recorded assistant message (bounded context, not proof that work succeeded):",
      lastText,
    ].join("\n\n"),
  };
}
