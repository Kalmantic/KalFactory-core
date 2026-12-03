import type { Event as OpenCodeEvent } from "@opencode-ai/sdk/v2/client";
import type { OpenCodeEventSource, OpenCodeEventSourceInput } from "./event-consumer.js";
import type { OpenCodeV2Client, OpenCodeV2Event } from "./v2-client.js";

/**
 * Translates OpenCode 2.x server events into the 1.x SDK event shapes the
 * adapter's translateOpenCodeEvent consumes. Every mapping below was captured
 * from a real 2.3 execution (see .dev/opencode-v2-events-capture.log,
 * .dev/opencode-v2-error-events-capture.log,
 * .dev/opencode-v2-execution-failed-capture.log,
 * .dev/opencode-v2-permission-capture.json and
 * .dev/opencode-v2-childsession-capture.json); unmapped v2 event types return
 * null and are dropped.
 *
 * Event field notes: v2 session.execution.succeeded is the v1 session.idle
 * (turn completed) equivalent; v2 deltas carry assistantMessageID + ordinal
 * where v1 carries messageID + partID; v2 tool calls stream as discrete
 * lifecycle events instead of v1's message.part.updated tool parts.
 */
export interface OpenCodeV2TranslationContext {
  /** Tool call id → tool name, learned from session.tool.input.started. */
  toolNames?: Map<string, string>;
}

export function translateV2Event(
  event: OpenCodeV2Event,
  context?: OpenCodeV2TranslationContext,
): OpenCodeEvent | null {
  const data = (event.data ?? {}) as Record<string, unknown>;
  // v1 Event types carry a required top-level id; v2 events carry one too, so
  // pass it through (the adapter never reads it, but the shape stays complete).
  const id = typeof event.id === "string" ? event.id : "";
  switch (event.type) {
    case "session.execution.succeeded":
      return {
        id,
        type: "session.idle",
        properties: {
          sessionID: sessionIdOf(data),
        },
      } as unknown as OpenCodeEvent;
    case "session.text.delta":
    case "session.reasoning.delta":
      return {
        id,
        type: "message.part.delta",
        properties: {
          sessionID: sessionIdOf(data),
          messageID: stringOr(data.assistantMessageID),
          partID: partIdOf(data),
          field: event.type === "session.reasoning.delta" ? "reasoning" : "text",
          delta: stringOr(data.delta),
        },
      } as unknown as OpenCodeEvent;
    case "session.inbox.enqueued":
      return inboxEnqueuedFrom(id, data);
    case "session.retry.scheduled":
      return retryScheduledFrom(id, data);
    case "session.execution.failed":
      return executionFailedFrom(id, data);
    case "permission.asked":
      return permissionAskedFrom(id, data);
    case "session.tool.input.started":
      return toolPartStarted(id, data, context);
    case "session.tool.called":
      return toolPartCalled(id, data, context);
    case "session.tool.success":
      return toolPartSucceeded(id, data, context);
    case "session.created":
      return sessionCreatedFrom(id, data);
    case "session.usage.updated":
      return sessionUsageUpdatedFrom(id, data);
    case "session.renamed":
      return sessionRenamedFrom(id, data);
    case "session.deleted":
      // Live-captured (see .dev/opencode-v2-session-delete-capture.json):
      // {sessionID} — v1's handler removes tracked child sessions from the
      // subagent pipeline.
      return {
        id,
        type: "session.deleted",
        properties: {
          sessionID: sessionIdOf(data),
        },
      } as unknown as OpenCodeEvent;
    default:
      // Connect lifecycle noise (server.connected, catalog .updated events,
      // inbox delivery, step, tool.progress and shell lifecycle events) has no
      // v1 equivalent the adapter consumes; drop it rather than guessing a
      // translation.
      return null;
  }
}

/**
 * The v2 inbox admission carries the user message id (inboxID) and the
 * enqueued item; surface a user message.updated so the adapter's user echo
 * fires. v1 learns the same fact from its own message.updated stream.
 * Non-user items stay dropped.
 */
function inboxEnqueuedFrom(id: string, data: Record<string, unknown>): OpenCodeEvent | null {
  const item =
    typeof data.item === "object" && data.item !== null
      ? (data.item as Record<string, unknown>)
      : undefined;
  const inboxId = stringOr(data.inboxID);
  if (item?.type !== "user" || inboxId === undefined) {
    return null;
  }
  return {
    id,
    type: "message.updated",
    properties: {
      info: {
        id: inboxId,
        sessionID: sessionIdOf(data),
        role: "user",
      },
    },
  } as unknown as OpenCodeEvent;
}

/**
 * v2 carries provider retries as a dedicated event; v1 delivered the same
 * fact as session.status {type:"retry"}. Map attempt + error message so the
 * adapter keeps its transient-retry timeline item and its terminal
 * usage-limit fail. The turn stays active either way.
 */
function retryScheduledFrom(id: string, data: Record<string, unknown>): OpenCodeEvent | null {
  const error = recordOr(data.error);
  const message = typeof error?.message === "string" ? error.message : "";
  const attempt = typeof data.attempt === "number" ? data.attempt : 1;
  return {
    id,
    type: "session.status",
    properties: {
      sessionID: sessionIdOf(data),
      status: {
        type: "retry",
        attempt,
        ...(message ? { message } : {}),
      },
    },
  } as unknown as OpenCodeEvent;
}

/**
 * The terminal v2 failure event (live-captured as provider.no-route; carries
 * {type, message} like the retry errors). v1 delivered the same fact as
 * session.error, which the adapter maps to turn_failed (or turn_canceled for
 * abort-style errors).
 */
function executionFailedFrom(id: string, data: Record<string, unknown>): OpenCodeEvent | null {
  return {
    id,
    type: "session.error",
    properties: {
      sessionID: sessionIdOf(data),
      error: recordOr(data.error) ?? { message: "OpenCode execution failed." },
    },
  } as unknown as OpenCodeEvent;
}

function sessionIdOf(data: Record<string, unknown>): string {
  return stringOr(data.sessionID) ?? "";
}

/**
 * Live-captured session.created (see
 * .dev/opencode-v2-childsession-capture.json): {sessionID, slug, version,
 * projectID, location, subpath, parentID?, title?, agent?}. v1's handler reads
 * info.id/parentID/title/directory/agent/cost — the main session becomes
 * thread_started, and a parentID turns the event into child detection so the
 * subagent pipeline picks the child up live.
 */
function sessionCreatedFrom(id: string, data: Record<string, unknown>): OpenCodeEvent | null {
  const sessionId = sessionIdOf(data);
  if (sessionId === "") {
    return null;
  }
  const parentID = stringOr(data.parentID);
  const title = stringOr(data.title);
  const agent = stringOr(data.agent);
  const location = recordOr(data.location);
  return {
    id,
    type: "session.created",
    properties: {
      info: {
        id: sessionId,
        sessionID: sessionId,
        ...(location?.directory !== undefined ? { directory: location.directory } : {}),
        ...(parentID !== undefined ? { parentID } : {}),
        ...(title !== undefined ? { title } : {}),
        ...(agent !== undefined ? { agent } : {}),
      },
    },
  } as unknown as OpenCodeEvent;
}

/**
 * Live-captured usage.updated: {sessionID, cost, tokens}. v1's handler reads
 * info.cost for live cost accumulation (cost 0 is skipped by its positive
 * check, matching the free models).
 */
function sessionUsageUpdatedFrom(id: string, data: Record<string, unknown>): OpenCodeEvent | null {
  const sessionId = sessionIdOf(data);
  if (sessionId === "") {
    return null;
  }
  return {
    id,
    type: "session.updated",
    properties: {
      info: {
        id: sessionId,
        sessionID: sessionId,
        ...(typeof data.cost === "number" ? { cost: data.cost } : {}),
      },
    },
  } as unknown as OpenCodeEvent;
}

/** Live-captured renamed: {sessionID, title} — the session's display title. */
function sessionRenamedFrom(id: string, data: Record<string, unknown>): OpenCodeEvent | null {
  const sessionId = sessionIdOf(data);
  const title = stringOr(data.title);
  if (sessionId === "" || title === undefined) {
    return null;
  }
  return {
    id,
    type: "session.updated",
    properties: {
      info: {
        id: sessionId,
        sessionID: sessionId,
        title,
      },
    },
  } as unknown as OpenCodeEvent;
}

/**
 * Live-captured tool call lifecycle (see
 * .dev/opencode-v2-permission-capture.json): input.started {sessionID,
 * assistantMessageID, id, name} → called {…, input, executed:false} → success
 * {…, content: [{type:"text",text}], metadata: {status, exit, truncated}}.
 * v1 delivers the same facts as message.part.updated tool parts keyed by the
 * call id; the tool NAME only arrives on input.started, so the source keeps a
 * per-subscription call-id → name registry and events without a known name
 * stay dropped rather than rendering a nameless tool call.
 */
function toolPartFrom(
  id: string,
  data: Record<string, unknown>,
  name: string,
  state: Record<string, unknown>,
): OpenCodeEvent {
  const callId = stringOr(data.id) ?? "";
  return {
    id,
    type: "message.part.updated",
    properties: {
      part: {
        id: callId,
        sessionID: sessionIdOf(data),
        messageID: stringOr(data.assistantMessageID) ?? "",
        type: "tool",
        callID: callId,
        tool: name,
        state,
      },
    },
  } as unknown as OpenCodeEvent;
}

function toolPartStarted(
  id: string,
  data: Record<string, unknown>,
  context?: OpenCodeV2TranslationContext,
): OpenCodeEvent | null {
  const callId = stringOr(data.id);
  const name = stringOr(data.name);
  if (callId === undefined || name === undefined) {
    return null;
  }
  context?.toolNames?.set(callId, name);
  return toolPartFrom(id, data, name, { status: "running" });
}

function toolPartCalled(
  id: string,
  data: Record<string, unknown>,
  context?: OpenCodeV2TranslationContext,
): OpenCodeEvent | null {
  const callId = stringOr(data.id);
  const name = callId !== undefined ? context?.toolNames?.get(callId) : undefined;
  if (callId === undefined || name === undefined) {
    return null;
  }
  return toolPartFrom(id, data, name, {
    status: "running",
    ...(data.input !== undefined ? { input: data.input } : {}),
  });
}

function toolPartSucceeded(
  id: string,
  data: Record<string, unknown>,
  context?: OpenCodeV2TranslationContext,
): OpenCodeEvent | null {
  const callId = stringOr(data.id);
  const name = callId !== undefined ? context?.toolNames?.get(callId) : undefined;
  if (callId === undefined || name === undefined) {
    return null;
  }
  return toolPartFrom(id, data, name, {
    status: "completed",
    ...(Array.isArray(data.content) ? { output: data.content } : {}),
    ...(recordOr(data.metadata) ? { metadata: data.metadata } : {}),
  });
}

/**
 * Live-captured permission.asked (see
 * .dev/opencode-v2-permission-capture.json): {id: "per_...", sessionID,
 * action: "shell", resources: ["echo x"], save: ["echo *"], source: {type:
 * "tool", messageID, id}}. v1's handler reads sessionID, id, permission (the
 * action name), patterns, and metadata.command for shell actions; the save
 * options and source stay unconsumed, and only the shell action carries a
 * command in its resources — file actions carry paths.
 */
function permissionAskedFrom(id: string, data: Record<string, unknown>): OpenCodeEvent | null {
  const requestId = stringOr(data.id);
  const action = stringOr(data.action);
  if (requestId === undefined || action === undefined) {
    return null;
  }
  const resources = Array.isArray(data.resources)
    ? data.resources.filter((resource): resource is string => typeof resource === "string")
    : [];
  const firstResource = resources[0];
  return {
    id,
    type: "permission.asked",
    properties: {
      sessionID: sessionIdOf(data),
      id: requestId,
      permission: action,
      patterns: resources,
      ...(action === "shell" && firstResource !== undefined
        ? { metadata: { command: firstResource } }
        : {}),
    },
  } as unknown as OpenCodeEvent;
}

function stringOr(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function recordOr(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function partIdOf(data: Record<string, unknown>): string | undefined {
  const ordinal = typeof data.ordinal === "number" ? data.ordinal : undefined;
  const messageID = stringOr(data.assistantMessageID);
  if (messageID === undefined || ordinal === undefined) return undefined;
  return `${messageID}-p${ordinal}`;
}

export interface OpenCodeV2EventSourceOptions {
  client: OpenCodeV2Client;
  processExit?: Promise<Error>;
}

/**
 * An OpenCodeEventSource over the v2 /api/event SSE stream. Mirrors the v1
 * consumer's contract: ready() resolves once the stream is established, and
 * subscribe() delivers translated 1.x events plus the server-exit failure.
 * The stream reconnects with backoff when it drops, and the first delivery
 * on a new connection announces "reconnected" so the adapter repairs the gap
 * exactly like it does for the 1.x consumer. Untranslatable v2 events are
 * dropped silently — the v1 consumer has no equivalent handling either.
 */
export class OpenCodeV2EventSource implements OpenCodeEventSource {
  private readonly options: OpenCodeV2EventSourceOptions;
  private exited = false;
  private stopCurrent: (() => void) | undefined;

  constructor(options: OpenCodeV2EventSourceOptions) {
    this.options = options;
  }

  async ready(): Promise<void> {
    // The SSE stream connects on first subscribe; there is no separate
    // readiness probe for v2. Subscription success is readiness.
    return Promise.resolve();
  }

  subscribe(listener: (input: OpenCodeEventSourceInput) => void): () => void {
    const exited = () => this.exited;
    let connections = 0;
    let announceReconnect = false;
    // Per-subscription tool call registry: v2 announces a tool's name only on
    // input.started, but called/success reference it by call id alone. It
    // survives reconnects so tool parts stay correlatable across a gap.
    const toolNames = new Map<string, string>();

    const reconnectLoop = async (): Promise<void> => {
      let backoffMs = 100;
      // `exited` is flipped by the stop/exit callbacks outside this loop, so
      // the loop head cannot read it; break points cover both wake-up paths.
      for (;;) {
        await new Promise<void>((resolve) => {
          this.stopCurrent = this.options.client.subscribeEvents((event: OpenCodeV2Event) => {
            if (exited()) return;
            if (event.type === "server-exited") return;
            try {
              // Like the 1.x consumer, "reconnected" is announced only once
              // a new connection actually delivers again — a failed
              // reconnect never claims recovery.
              if (announceReconnect) {
                announceReconnect = false;
                listener({ type: "reconnected" });
              }
              const translated = translateV2Event(event, { toolNames });
              // Translated bare events ({type, properties}) are what the
              // session's unwrapOpenCodeGlobalEvent consumes; GlobalEvent
              // envelopes are optional.
              if (translated) listener(translated as unknown as OpenCodeEventSourceInput);
            } catch {
              // A session callback cannot tear down the stream, same as the
              // 1.x consumer's publish guard.
            }
          }, resolve);
        });
        connections += 1;
        if (exited()) break;
        // At least one prior stream ended, so the next delivery is a reconnect.
        announceReconnect = connections >= 1;
        backoffMs = Math.min(backoffMs * 2, V2_RECONNECT_MAX_BACKOFF_MS);
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
        if (exited()) break;
      }
    };
    void reconnectLoop();

    const exitWatch = this.options.processExit;
    if (exitWatch) {
      void exitWatch.then((error: Error) => {
        this.exited = true;
        this.stopCurrent?.();
        listener({ type: "server-exited", error });
        return undefined;
      });
    }
    return () => {
      this.exited = true;
      this.stopCurrent?.();
    };
  }

  /** Generation-teardown counterpart of the 1.x consumer's close(). */
  close(): void {
    this.exited = true;
    this.stopCurrent?.();
  }
}

const V2_RECONNECT_MAX_BACKOFF_MS = 5_000;
