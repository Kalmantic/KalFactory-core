import { readFileSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import type { OpenCodeV2Client, OpenCodeV2Event } from "./v2-client.js";
import {
  OpenCodeV2EventSource,
  translateV2Event,
  type OpenCodeV2TranslationContext,
} from "./v2-event-source.js";

function capturedEvents(): OpenCodeV2Event[] {
  return captureFileEvents(
    "/Users/kmac/work/Software-Factory-Core/.dev/opencode-v2-events-capture.log",
  );
}

function captureFileEvents(path: string): OpenCodeV2Event[] {
  const text = readFileSync(path, "utf8");
  const events: OpenCodeV2Event[] = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("data: ") || !line.trim()) continue;
    try {
      events.push(JSON.parse(line.slice(6)) as OpenCodeV2Event);
    } catch {
      // heartbeat or malformed line: skip
    }
  }
  return events;
}

describe("opencode v2 event translation", () => {
  test("maps the real captured execution lifecycle into the v1 shapes", () => {
    const events = capturedEvents();
    expect(events.length).toBeGreaterThan(20);
    const translated = events
      .map((event) => translateV2Event(event))
      .filter((event): event is NonNullable<ReturnType<typeof translateV2Event>> => event !== null);
    const types = translated.map((event) => (event as { type: string }).type);
    // The real run must produce exactly one turn-completion (session.idle).
    expect(types.filter((type) => type === "session.idle")).toHaveLength(1);
    // Text and reasoning deltas both map to message.part.delta.
    const partDeltas = translated.filter(
      (event) => (event as { type: string }).type === "message.part.delta",
    );
    expect(partDeltas.length).toBe(36);
    const fields = partDeltas.map(
      (event) => (event as { properties: { field?: string } }).properties.field,
    );
    expect(fields).toContain("text");
    expect(fields).toContain("reasoning");
    expect(partDeltas[0]).toMatchObject({
      properties: { sessionID: expect.any(String), messageID: expect.any(String) },
    });
  });

  test("drops connect-lifecycle noise the adapter does not consume", () => {
    for (const type of [
      "server.connected",
      "agent.updated",
      "model.updated",
      "provider.updated",
      "plugin.updated",
      "session.inbox.delivered",
      "session.step.started",
      "session.execution.started",
      "session.reasoning.started",
      "session.text.started",
    ]) {
      expect(translateV2Event({ type, data: {} })).toBeNull();
    }
  });

  test("maps the inbox admission into a user message.updated echo carrier", () => {
    const mapped = translateV2Event({
      type: "session.inbox.enqueued",
      data: {
        inboxID: "msg_user_1",
        sessionID: "ses_1",
        item: { type: "user", payload: { text: "hello v2" }, delivery: "steer" },
      },
    });
    expect(mapped).toMatchObject({
      type: "message.updated",
      properties: { info: { id: "msg_user_1", sessionID: "ses_1", role: "user" } },
    });
    // Non-user inbox items stay dropped rather than guessed at.
    expect(
      translateV2Event({
        type: "session.inbox.enqueued",
        data: { inboxID: "msg_x", sessionID: "ses_1", item: { type: "system" } },
      }),
    ).toBeNull();
    expect(translateV2Event({ type: "session.inbox.enqueued", data: {} })).toBeNull();
  });

  test("maps usage.updated into a session-updated carrier with live cost", () => {
    const mapped = translateV2Event({
      type: "session.usage.updated",
      data: {
        sessionID: "ses_1",
        cost: 0.42,
        tokens: { input: 54, output: 4, reasoning: 515, cache: { read: 6264, write: 0 } },
      },
    });
    // v1's handler reads info.id/sessionID/cost — a session.updated without
    // info crashes it, so the carrier must always include the info record.
    expect(mapped).toMatchObject({
      type: "session.updated",
      properties: { info: { id: "ses_1", sessionID: "ses_1", cost: 0.42 } },
    });
    // Missing cost stays absent rather than fabricating a zero.
    const noCost = translateV2Event({
      type: "session.usage.updated",
      data: { sessionID: "ses_1", tokens: {} },
    });
    expect(
      (noCost as { properties: { info: Record<string, unknown> } }).properties.info.cost,
    ).toBeUndefined();
  });

  test("maps session.created into the v1 session info carrier", () => {
    // Main session (live-captured shape, no parentID): thread_started source.
    const main = translateV2Event({
      type: "session.created",
      data: {
        sessionID: "ses_parent",
        slug: "misty-forest",
        version: "2.3.0",
        projectID: "proj_1",
        location: { directory: "/w" },
        subpath: "",
      },
    });
    expect(main).toMatchObject({
      type: "session.created",
      properties: { info: { id: "ses_parent", sessionID: "ses_parent", directory: "/w" } },
    });
    expect(
      (main as { properties: { info: Record<string, unknown> } }).properties.info.parentID,
    ).toBeUndefined();

    // Child session (live-captured from a real task-tool spawn): the parentID,
    // title and agent drive the adapter's subagent detection.
    const child = translateV2Event({
      type: "session.created",
      data: {
        sessionID: "ses_child",
        slug: "mighty-comet",
        version: "2.3.0",
        projectID: "proj_1",
        location: { directory: "/w" },
        subpath: "",
        parentID: "ses_parent",
        title: "Return child-ok",
        agent: "general",
      },
    });
    expect(child).toMatchObject({
      type: "session.created",
      properties: {
        info: {
          id: "ses_child",
          sessionID: "ses_child",
          directory: "/w",
          parentID: "ses_parent",
          title: "Return child-ok",
          agent: "general",
        },
      },
    });
    // Without a session id the event stays dropped.
    expect(translateV2Event({ type: "session.created", data: {} })).toBeNull();
  });

  test("maps the live-captured session deletion into the v1 remove carrier", () => {
    // From .dev/opencode-v2-session-delete-capture.json: a real DELETE via the
    // API emits {sessionID} — v1's handler removes tracked child sessions.
    const mapped = translateV2Event({
      type: "session.deleted",
      data: { sessionID: "ses_child_1" },
    });
    expect(mapped).toMatchObject({
      type: "session.deleted",
      properties: { sessionID: "ses_child_1" },
    });
  });

  test("maps renamed into a session-updated title carrier", () => {
    // Live-captured: {"sessionID": "...", "title": "Spawn child-ok subagent"}.
    const mapped = translateV2Event({
      type: "session.renamed",
      data: { sessionID: "ses_1", title: "Spawn child-ok subagent" },
    });
    expect(mapped).toMatchObject({
      type: "session.updated",
      properties: { info: { id: "ses_1", sessionID: "ses_1", title: "Spawn child-ok subagent" } },
    });
    expect(translateV2Event({ type: "session.renamed", data: { sessionID: "ses_1" } })).toBeNull();
  });

  test("maps the real captured failing run into retry-status carriers", () => {
    // .dev/opencode-v2-error-events-capture.log holds a real 2.3 run whose
    // provider 503s: step.started + retry.scheduled pairs, no completion.
    const events = captureFileEvents(
      "/Users/kmac/work/Software-Factory-Core/.dev/opencode-v2-error-events-capture.log",
    );
    expect(events.length).toBeGreaterThan(10);
    const translated = events
      .map((event) => translateV2Event(event))
      .filter((event): event is NonNullable<ReturnType<typeof translateV2Event>> => event !== null);
    const types = translated.map((event) => (event as { type: string }).type);
    // Every retry.scheduled becomes a session.status retry carrier...
    const retries = events.filter((event) => event.type === "session.retry.scheduled");
    expect(retries.length).toBeGreaterThanOrEqual(3);
    expect(types.filter((type) => type === "session.status")).toHaveLength(retries.length);
    // ...carrying the provider error message and the upcoming attempt number.
    const firstRetry = translated.find(
      (event) => (event as { type: string }).type === "session.status",
    ) as { properties: { status: { type: string; attempt: number; message?: string } } };
    expect(firstRetry.properties.status.type).toBe("retry");
    expect(firstRetry.properties.status.attempt).toBe(2);
    expect(firstRetry.properties.status.message).toContain("engine overloaded");
    // The failing run never reaches idle or a terminal error inside the
    // captured window, and step lifecycle events stay dropped.
    expect(types).not.toContain("session.idle");
    expect(types).not.toContain("session.error");
    expect(types).not.toContain("message.part.delta");
  });

  test("maps a retry without an error message to a bare attempt carrier", () => {
    const mapped = translateV2Event({
      type: "session.retry.scheduled",
      data: { sessionID: "ses_1", assistantMessageID: "msg_1", attempt: 4 },
    });
    expect(mapped).toMatchObject({
      type: "session.status",
      properties: { sessionID: "ses_1", status: { type: "retry", attempt: 4 } },
    });
    expect(
      (mapped as { properties: { status: { message?: string } } }).properties.status.message,
    ).toBeUndefined();
  });

  test("maps the terminal execution failure into a v1 session error", () => {
    // Live-captured from a real 2.3 run whose project-local provider had no
    // route from a neutral serve cwd (provider.no-route).
    const mapped = translateV2Event({
      type: "session.execution.failed",
      data: {
        sessionID: "ses_1",
        error: { type: "provider.no-route", message: "Model has no route" },
      },
    });
    expect(mapped).toMatchObject({
      type: "session.error",
      properties: {
        sessionID: "ses_1",
        error: { type: "provider.no-route", message: "Model has no route" },
      },
    });
    expect(
      translateV2Event({ type: "session.execution.failed", data: { sessionID: "ses_1" } }),
    ).toMatchObject({
      type: "session.error",
      properties: { error: { message: "OpenCode execution failed." } },
    });
  });

  test("maps the live-captured permission ask into the v1 permission request", () => {
    // From .dev/opencode-v2-permission-capture.json: a real 2.3 shell ask.
    const mapped = translateV2Event({
      type: "permission.asked",
      data: {
        id: "per_1ff2ffe39001X5fvFckMFPIz4x",
        sessionID: "ses_1",
        action: "shell",
        resources: ["echo permission-probe-7f3"],
        save: ["echo *"],
        source: { type: "tool", messageID: "msg_1", id: "chatcmpl-tool-1" },
      },
    });
    expect(mapped).toMatchObject({
      type: "permission.asked",
      properties: {
        sessionID: "ses_1",
        id: "per_1ff2ffe39001X5fvFckMFPIz4x",
        permission: "shell",
        patterns: ["echo permission-probe-7f3"],
        metadata: { command: "echo permission-probe-7f3" },
      },
    });
    // File actions carry paths, not commands: no command metadata.
    const fileAsk = translateV2Event({
      type: "permission.asked",
      data: {
        id: "per_2",
        sessionID: "ses_1",
        action: "edit",
        resources: ["src/index.ts"],
      },
    });
    expect(fileAsk).toMatchObject({
      properties: { permission: "edit", patterns: ["src/index.ts"] },
    });
    expect((fileAsk as { properties: { metadata?: unknown } }).properties.metadata).toBeUndefined();
    // Requests without an id or action stay dropped.
    expect(translateV2Event({ type: "permission.asked", data: { sessionID: "ses_1" } })).toBeNull();
    expect(
      translateV2Event({ type: "permission.asked", data: { id: "per_3", sessionID: "ses_1" } }),
    ).toBeNull();
  });

  test("maps the live-captured tool call lifecycle into tool part updates", () => {
    // From .dev/opencode-v2-permission-capture.json: a real 2.3 shell call.
    const context: OpenCodeV2TranslationContext = { toolNames: new Map() };
    const started = translateV2Event(
      {
        type: "session.tool.input.started",
        data: {
          sessionID: "ses_1",
          assistantMessageID: "msg_a",
          id: "chatcmpl-tool-1",
          name: "shell",
        },
      },
      context,
    );
    expect(started).toMatchObject({
      type: "message.part.updated",
      properties: {
        part: {
          id: "chatcmpl-tool-1",
          callID: "chatcmpl-tool-1",
          sessionID: "ses_1",
          messageID: "msg_a",
          type: "tool",
          tool: "shell",
          state: { status: "running" },
        },
      },
    });

    const called = translateV2Event(
      {
        type: "session.tool.called",
        data: {
          sessionID: "ses_1",
          assistantMessageID: "msg_a",
          id: "chatcmpl-tool-1",
          input: { command: "echo hi" },
          executed: false,
        },
      },
      context,
    );
    expect(called).toMatchObject({
      properties: {
        part: { tool: "shell", state: { status: "running", input: { command: "echo hi" } } },
      },
    });

    const success = translateV2Event(
      {
        type: "session.tool.success",
        data: {
          sessionID: "ses_1",
          assistantMessageID: "msg_a",
          id: "chatcmpl-tool-1",
          content: [{ type: "text", text: "hi\n" }],
          metadata: { status: "completed", exit: 0, truncated: false },
          executed: false,
        },
      },
      context,
    );
    expect(success).toMatchObject({
      properties: {
        part: {
          tool: "shell",
          state: {
            status: "completed",
            output: [{ type: "text", text: "hi\n" }],
            metadata: { exit: 0 },
          },
        },
      },
    });

    // Without the name registry, called/success drop instead of rendering a
    // nameless tool call.
    expect(
      translateV2Event({
        type: "session.tool.called",
        data: { sessionID: "ses_1", id: "chatcmpl-tool-2", input: {} },
      }),
    ).toBeNull();
    expect(
      translateV2Event({
        type: "session.tool.success",
        data: { sessionID: "ses_1", id: "chatcmpl-tool-2", content: [] },
      }),
    ).toBeNull();
    // input.started without a call id or name stays dropped too.
    expect(
      translateV2Event({ type: "session.tool.input.started", data: { sessionID: "ses_1" } }),
    ).toBeNull();
  });
});

type V2EventListener = (event: OpenCodeV2Event) => void;
type EmitSink = V2EventListener[];

function fakeClient(emit: EmitSink) {
  return {
    subscribeEvents: vi.fn((listener: V2EventListener) => {
      emit.push(listener);
      return () => undefined;
    }),
  } as unknown as OpenCodeV2Client;
}

describe("opencode v2 event source", () => {
  test("delivers translated events and drops the noise", async () => {
    const emit: EmitSink = [];
    const source = new OpenCodeV2EventSource({ client: fakeClient(emit) });
    await source.ready();
    const received: Array<unknown> = [];
    source.subscribe((input) => received.push(input));
    expect(emit.length).toBe(1);
    const listener = emit[0];
    listener({ type: "server.connected", data: {} });
    listener({
      type: "session.text.delta",
      data: { sessionID: "s1", assistantMessageID: "m1", ordinal: 0, delta: "ok" },
    });
    listener({ type: "session.execution.succeeded", data: { sessionID: "s1" } });
    expect(received).toHaveLength(2);
    expect(received[0]).toMatchObject({ type: "message.part.delta" });
    expect(received[1]).toMatchObject({ type: "session.idle", properties: { sessionID: "s1" } });
  });

  test("reconnects after a dropped stream and announces the gap on redelivery", async () => {
    const emit: EmitSink = [];
    let streams = 0;
    const endFirstStream = (listener: V2EventListener, onStreamEnd?: () => void) => {
      setImmediate(() => {
        // The first stream delivers one event, then the server closes it.
        listener({ type: "server.connected", data: {} });
        onStreamEnd?.();
      });
    };
    const client = {
      subscribeEvents: vi.fn((listener: V2EventListener, onStreamEnd?: () => void) => {
        streams += 1;
        emit.push(listener);
        if (streams === 1) endFirstStream(listener, onStreamEnd);
        return () => undefined;
      }),
    } as unknown as OpenCodeV2Client;
    const source = new OpenCodeV2EventSource({ client });
    await source.ready();
    const received: Array<unknown> = [];
    source.subscribe((input) => received.push(input));

    // The loop backs off and opens a second connection.
    await vi.waitFor(() => expect(streams).toBe(2));
    // The first delivery on the new connection announces the gap, then the
    // translated event flows like normal.
    emit[1]?.({ type: "session.execution.succeeded", data: { sessionID: "s1" } });
    const receivedTypes = () => received.map((event) => (event as { type?: string }).type ?? "");
    await vi.waitFor(() => {
      expect(receivedTypes()).toContain("reconnected");
      expect(receivedTypes()).toContain("session.idle");
    });
  });

  test("surfaces the server exit and stops delivering after it", async () => {
    const emit: EmitSink = [];
    const source = new OpenCodeV2EventSource({
      client: fakeClient(emit),
      processExit: Promise.resolve(new Error("gone")),
    });
    await source.ready();
    const received: Array<unknown> = [];
    source.subscribe((input) => received.push(input));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ type: "server-exited" });
    emit[0]({ type: "session.text.delta", data: {} });
    expect(received).toHaveLength(1);
  });
});
