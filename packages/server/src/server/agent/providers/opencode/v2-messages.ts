/**
 * Maps OpenCode v2 server payloads into the message shape the opencode
 * adapter consumes ({ info, parts }). Every v2 part type below — text,
 * reasoning, tool — was captured from real 2.3 streamed output (see
 * .dev/opencode-v2-shapes-capture.json and opencode-v2-toolcall-capture.json);
 * nothing here is guessed.
 *
 * Known first-cut limitations, deliberate: v1 file/image prompt parts have no
 * v2 body field yet and are dropped from the prompt text; v2 "idle" messages
 * have no v1 equivalent and are skipped.
 */

export interface V2UserMessage {
  id: string;
  sessionID?: string;
  time?: { created?: number };
  type: "user";
  payload?: { text?: string };
}

export interface V2ContentPart {
  type: string;
  id?: string;
  text?: string;
  name?: string;
  time?: { created?: number; completed?: number };
  state?: {
    status?: string;
    input?: unknown;
    content?: Array<{ type?: string; text?: string }>;
    metadata?: Record<string, unknown>;
  };
}

export interface V2AssistantMessage {
  id: string;
  type: "assistant";
  agent?: string;
  model?: { id?: string; providerID?: string };
  time?: { created?: number; completed?: number };
  content?: V2ContentPart[];
  finish?: string;
  cost?: number;
  tokens?: {
    input?: number;
    output?: number;
    reasoning?: number;
    cache?: { read?: number; write?: number };
  };
}

export type V2Message = V2UserMessage | V2AssistantMessage | { type: string };

export interface BridgedMessagePart {
  id: string;
  sessionID: string;
  messageID: string;
  type: string;
  text?: string;
  callID?: string;
  tool?: string;
  state?: unknown;
  time?: unknown;
  metadata?: Record<string, unknown>;
}

export interface BridgedSessionMessage {
  info: {
    id: string;
    sessionID: string;
    role: "user" | "assistant";
    time: { created: number; completed?: number };
    agent: string;
    model: { providerID: string; modelID: string };
    mode?: string;
    parentID?: string;
    cost?: number;
    tokens?: {
      input: number;
      output: number;
      reasoning: number;
      cache: { read: number; write: number };
    };
    finish?: string;
  };
  parts: BridgedMessagePart[];
}

/** Flatten v1 prompt parts (text only) into the v2 `text` body field. */
export function buildV2PromptText(parts: Array<{ type: string; text?: string }>): string {
  return parts
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n");
}

function mapContentPart(
  sessionId: string,
  messageId: string,
  part: V2ContentPart,
  ordinal: number,
): BridgedMessagePart | null {
  const partId = `${messageId}-p${ordinal}`;
  if (part.type === "text") {
    return {
      id: partId,
      sessionID: sessionId,
      messageID: messageId,
      type: "text",
      text: part.text ?? "",
    };
  }
  if (part.type === "reasoning") {
    return {
      id: partId,
      sessionID: sessionId,
      messageID: messageId,
      type: "reasoning",
      text: part.text ?? "",
      time: { start: part.time?.created ?? 0, end: part.time?.completed },
    };
  }
  if (part.type === "tool") {
    const state = part.state ?? {};
    const v1State =
      state.status === "error"
        ? { ...state, output: state.content }
        : { ...state, output: state.content };
    return {
      id: partId,
      sessionID: sessionId,
      messageID: messageId,
      type: "tool",
      callID: part.id ?? partId,
      tool: part.name ?? "unknown",
      state: v1State,
    };
  }
  return null;
}

function mapUserMessage(sessionId: string, user: V2UserMessage): BridgedSessionMessage {
  const messageId = user.id;
  return {
    info: {
      id: messageId,
      sessionID: sessionId,
      role: "user",
      time: { created: user.time?.created ?? 0 },
      agent: "build",
      model: { providerID: "", modelID: "" },
    },
    parts: [
      {
        id: `${messageId}-p0`,
        sessionID: sessionId,
        messageID: messageId,
        type: "text",
        text: user.payload?.text ?? "",
      },
    ],
  };
}

function mapAssistantTokens(
  assistant: V2AssistantMessage,
): BridgedSessionMessage["info"]["tokens"] {
  return {
    input: assistant.tokens?.input ?? 0,
    output: assistant.tokens?.output ?? 0,
    reasoning: assistant.tokens?.reasoning ?? 0,
    cache: {
      read: assistant.tokens?.cache?.read ?? 0,
      write: assistant.tokens?.cache?.write ?? 0,
    },
  };
}

function mapAssistantMessage(
  sessionId: string,
  assistant: V2AssistantMessage,
): BridgedSessionMessage {
  const messageId = assistant.id;
  const parts = (assistant.content ?? [])
    .map((part, index) => mapContentPart(sessionId, messageId, part, index))
    .filter((part): part is BridgedMessagePart => part !== null);
  return {
    info: {
      id: messageId,
      sessionID: sessionId,
      role: "assistant",
      time: {
        created: assistant.time?.created ?? 0,
        completed: assistant.time?.completed,
      },
      agent: assistant.agent ?? "build",
      mode: assistant.agent ?? "build",
      parentID: "",
      model: {
        providerID: assistant.model?.providerID ?? "",
        modelID: assistant.model?.id ?? "",
      },
      cost: assistant.cost ?? 0,
      tokens: mapAssistantTokens(assistant),
      finish: assistant.finish,
    },
    parts,
  };
}

export function mapV2Message(sessionId: string, message: V2Message): BridgedSessionMessage | null {
  if (message.type === "user") {
    return mapUserMessage(sessionId, message as V2UserMessage);
  }
  if (message.type === "assistant") {
    return mapAssistantMessage(sessionId, message as V2AssistantMessage);
  }
  // v2 emits "idle" and other lifecycle messages with no v1 equivalent.
  return null;
}

export function mapV2Messages(sessionId: string, messages: V2Message[]): BridgedSessionMessage[] {
  return messages
    .map((message) => mapV2Message(sessionId, message))
    .filter((message): message is BridgedSessionMessage => message !== null);
}
