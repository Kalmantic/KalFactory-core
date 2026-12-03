import type { AgentUsage, ToolCallDetail } from "../../agent-sdk-types.js";

export type AgyStreamEvent =
  | { type: "init"; conversationId: string }
  | { type: "text"; text: string }
  | {
      type: "tool_start";
      callId: string;
      name: string;
      detail: ToolCallDetail;
    }
  | {
      type: "tool_end";
      callId: string;
      name: string;
      detail: ToolCallDetail;
    }
  | {
      type: "result";
      status: string;
      response: string;
      conversationId?: string;
      usage?: AgentUsage;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function readNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function parseAgyStreamLine(line: string): AgyStreamEvent | null {
  const trimmed = line.trim();
  if (trimmed.length === 0) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) {
    return null;
  }
  const event = readString(parsed.event);
  if (event === "init") {
    const conversationId = readString(parsed.conversation_id);
    if (!conversationId) {
      return null;
    }
    return { type: "init", conversationId };
  }
  if (event === "result" && isRecord(parsed.result)) {
    const result = parsed.result;
    return {
      type: "result",
      status: readString(result.status) ?? "FAILED",
      response: typeof result.response === "string" ? result.response : "",
      conversationId: readString(result.conversation_id),
      usage: mapUsage(result.usage),
    };
  }
  if (event !== "step_update" || !isRecord(parsed.step_update)) {
    return null;
  }
  return mapStepUpdate(parsed.step_update);
}

function mapStepUpdate(step: Record<string, unknown>): AgyStreamEvent | null {
  const stepType = readString(step.step_type);
  const state = readString(step.state);
  const text = readString(step.text_delta);
  if (stepType === "agent_response" && text) {
    return { type: "text", text };
  }
  if (stepType !== "tool") {
    return null;
  }
  const toolInfo = isRecord(step.tool_info) ? step.tool_info : {};
  const name = readString(step.tool_name) ?? readString(toolInfo.name) ?? "tool";
  const params = isRecord(toolInfo.parameters) ? toolInfo.parameters : {};
  const output = typeof toolInfo.output === "string" ? toolInfo.output : undefined;
  const callId = `step-${readNumber(step.step_index) ?? name}`;
  const detail = mapToolDetail(name, params, output);
  if (state === "ACTIVE") {
    return { type: "tool_start", callId, name, detail };
  }
  if (state === "DONE") {
    return { type: "tool_end", callId, name, detail };
  }
  return null;
}

function mapUsage(value: unknown): AgentUsage | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  return {
    inputTokens: readNumber(value.input_tokens),
    cachedInputTokens: readNumber(value.cache_read_tokens),
    outputTokens: readNumber(value.output_tokens),
  };
}

const AGY_EDIT_TOOLS = new Set(["replace_file_content", "multi_replace_file_content", "sed_file"]);
const AGY_SEARCH_TOOLS = new Set(["grep_search", "find_by_name", "search_web"]);

export function mapToolDetail(
  name: string,
  params: Record<string, unknown>,
  output?: string,
): ToolCallDetail {
  const filePath =
    readString(params.TargetFile) ??
    readString(params.AbsolutePath) ??
    readString(params.Path) ??
    readString(params.path);
  const command = readString(params.CommandLine) ?? readString(params.command);
  if (name === "write_to_file" && filePath) {
    return { type: "write", filePath, content: output };
  }
  if (AGY_EDIT_TOOLS.has(name) && filePath) {
    return { type: "edit", filePath };
  }
  if (name === "run_command" && command) {
    return { type: "shell", command, output };
  }
  if (name === "view_file" && filePath) {
    return { type: "read", filePath, content: output };
  }
  if (AGY_SEARCH_TOOLS.has(name)) {
    return {
      type: "search",
      query: readString(params.Query) ?? readString(params.query) ?? name,
      content: output,
    };
  }
  return { type: "unknown", input: params, output: output ?? null };
}
