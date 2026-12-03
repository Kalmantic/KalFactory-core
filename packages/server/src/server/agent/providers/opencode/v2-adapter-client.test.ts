import { describe, expect, test, vi } from "vitest";
import type { OpenCodeV2Client, OpenCodeV2Event } from "./v2-client.js";
import { OpenCodeV2EventSource } from "./v2-event-source.js";
import {
  createOpenCodeV2Adapter,
  OpenCodeV2UnsupportedError,
  type OpenCodeV2Adapter,
} from "./v2-adapter-client.js";

type V2EventListener = (event: OpenCodeV2Event) => void;

interface WireCalls {
  sessionList: ReturnType<typeof vi.fn>;
  sessionCreate: ReturnType<typeof vi.fn>;
  sessionPrompt: ReturnType<typeof vi.fn>;
  sessionInterrupt: ReturnType<typeof vi.fn>;
  sessionMessages: ReturnType<typeof vi.fn>;
  sessionPermissionList: ReturnType<typeof vi.fn>;
  sessionPermissionReply: ReturnType<typeof vi.fn>;
  mcpAdd: ReturnType<typeof vi.fn>;
  mcpList: ReturnType<typeof vi.fn>;
  sessionGet: ReturnType<typeof vi.fn>;
  sessionDelete: ReturnType<typeof vi.fn>;
  sessionActive: ReturnType<typeof vi.fn>;
  subscribeEvents: ReturnType<typeof vi.fn>;
  listeners: V2EventListener[];
}

function wireWithCalls(): { wire: OpenCodeV2Client; calls: WireCalls } {
  const listeners: V2EventListener[] = [];
  const calls: WireCalls = {
    sessionList: vi.fn(async () => [
      {
        id: "ses_a",
        projectID: "proj_1",
        location: { directory: "/w" },
        time: { created: 1, updated: 2 },
      },
      {
        // Live-captured child shape: the list carries parentID on children.
        id: "ses_child",
        parentID: "ses_a",
        projectID: "proj_1",
        title: "Answer child-ok",
        agent: "general",
        model: { id: "m1", providerID: "opencode" },
        location: { directory: "/w" },
        time: { created: 3, updated: 4 },
      },
      {
        id: "ses_other_child",
        parentID: "ses_other",
        location: { directory: "/w" },
        time: { created: 5, updated: 6 },
      },
    ]),
    sessionCreate: vi.fn(async (directory: string) => ({
      id: "ses_new",
      location: { directory },
    })),
    sessionPrompt: vi.fn(async () => ({ admitted: true })),
    sessionInterrupt: vi.fn(async () => ({})),
    sessionMessages: vi.fn(async () => [{ id: "msg_u1", type: "user", payload: { text: "hi" } }]),
    sessionPermissionList: vi.fn(async () => [
      { id: "per_1", sessionID: "ses_new", action: "shell", resources: ["echo hi"] },
    ]),
    sessionPermissionReply: vi.fn(async () => undefined),
    mcpAdd: vi.fn(async () => undefined),
    mcpList: vi.fn(async () => [{ name: "probe", status: { status: "pending" } }]),
    sessionActive: vi.fn(async () => ({})),
    sessionGet: vi.fn(async (sessionId: string) => {
      if (sessionId !== "ses_a") throw new Error("not found");
      return {
        id: "ses_a",
        projectID: "proj_1",
        location: { directory: "/tmp/a" },
        time: { created: 1, updated: 2 },
      };
    }),
    sessionDelete: vi.fn(async () => undefined),
    subscribeEvents: vi.fn((listener: V2EventListener) => {
      listeners.push(listener);
      return () => undefined;
    }),
    listeners,
  };
  const wire = {
    sessionList: calls.sessionList,
    sessionCreate: calls.sessionCreate,
    sessionPrompt: calls.sessionPrompt,
    sessionInterrupt: calls.sessionInterrupt,
    sessionMessages: calls.sessionMessages,
    sessionPermissionList: calls.sessionPermissionList,
    sessionPermissionReply: calls.sessionPermissionReply,
    mcpAdd: calls.mcpAdd,
    mcpList: calls.mcpList,
    sessionGet: calls.sessionGet,
    sessionDelete: calls.sessionDelete,
    sessionActive: calls.sessionActive,
    subscribeEvents: calls.subscribeEvents,
  } as unknown as OpenCodeV2Client;
  return { wire, calls };
}

function adapterWithWire(): { adapter: OpenCodeV2Adapter; calls: WireCalls } {
  const { wire, calls } = wireWithCalls();
  const adapter = createOpenCodeV2Adapter({
    baseUrl: "http://127.0.0.1:1",
    password: "pw",
    client: wire,
  });
  return { adapter, calls };
}

describe("opencode v2 adapter client", () => {
  test("delegates the verified session operations to the wire client", async () => {
    const { adapter, calls } = adapterWithWire();
    const client = adapter.client;

    const created = await client.session.create({ directory: "/w" });
    expect(created.error).toBeUndefined();
    expect(created.data?.id).toBe("ses_new");
    expect(calls.sessionCreate).toHaveBeenCalledWith("/w");

    const prompt = await client.session.promptAsync({
      sessionID: "ses_a",
      parts: [{ type: "text", text: "hi" }],
    });
    expect(prompt.error).toBeUndefined();
    expect(calls.sessionPrompt).toHaveBeenCalledWith("ses_a", { text: "hi", resume: true });

    const aborted = await client.session.abort({ sessionID: "ses_a" });
    expect(aborted.error).toBeUndefined();
    expect(calls.sessionInterrupt).toHaveBeenCalledWith("ses_a");

    const messages = await client.session.messages({ sessionID: "ses_a" });
    expect(messages.error).toBeUndefined();
    const bridged = messages.data as unknown as Array<{ info: { id: string; role: string } }>;
    expect(bridged).toHaveLength(1);
    expect(bridged[0]?.info.role).toBe("user");

    const listed = await adapter.client.experimental.session.list({ directory: "/w" });
    expect(listed.error).toBeUndefined();
    expect((listed.data ?? []).map((session) => session.id)).toEqual([
      "ses_a",
      "ses_child",
      "ses_other_child",
    ]);
  });

  test("reads and deletes sessions over the direct endpoints", async () => {
    const { adapter, calls } = adapterWithWire();
    const client = adapter.client;

    const found = await client.session.get({ sessionID: "ses_a", directory: "/w" });
    expect(found.error).toBeUndefined();
    expect(found.data?.id).toBe("ses_a");
    expect((found.data as { directory?: string }).directory).toBe("/tmp/a");
    expect(calls.sessionGet).toHaveBeenCalledWith("ses_a");

    const missing = await client.session.get({ sessionID: "ses_missing" });
    expect(missing.data).toBeUndefined();
    expect(missing.error).toBeInstanceOf(Error);

    const deleted = await client.session.delete({ sessionID: "ses_a" });
    expect(deleted.error).toBeUndefined();
    expect(calls.sessionDelete).toHaveBeenCalledWith("ses_a");
  });

  test("reports the runner status from the active-session listing", async () => {
    const { adapter, calls } = adapterWithWire();
    const client = adapter.client;

    // Before a session exists the status map stays empty.
    const before = await client.session.status({ directory: "/w" });
    expect(before).toEqual({ data: {}, error: undefined });
    expect(calls.sessionActive).not.toHaveBeenCalled();

    await client.session.create({ directory: "/w" });

    // An idle session is absent from the active map — v1's reader calls that
    // idle, so the facade returns the empty record.
    const idle = await client.session.status({ directory: "/w" });
    expect(idle).toEqual({ data: {}, error: undefined });
    expect(calls.sessionActive).toHaveBeenCalled();

    // A running session translates to v1's "busy" entry.
    calls.sessionActive.mockResolvedValueOnce({ ses_new: { type: "running" } });
    const busy = await client.session.status({ directory: "/w" });
    expect(busy).toEqual({ data: { ses_new: { type: "busy" } }, error: undefined });
  });

  test("lists child sessions from the parent-linked listing", async () => {
    const { adapter } = adapterWithWire();
    const client = adapter.client;

    const children = await client.session.children({ sessionID: "ses_a" });
    expect(children.error).toBeUndefined();
    // Only this session's children survive the filter, with the v1 child-info
    // shape the adapter's hydration reads (id, parentID, title, directory,
    // agent, model).
    expect(children.data).toEqual([
      {
        id: "ses_child",
        parentID: "ses_a",
        title: "Answer child-ok",
        directory: "/w",
        agent: "general",
        model: { id: "m1", providerID: "opencode" },
      },
    ]);
  });

  test("answers metadata reads with error envelopes so callers degrade", async () => {
    const { adapter } = adapterWithWire();
    const client = adapter.client;

    const commands = await client.command.list({ directory: "/w" });
    expect(commands.data).toBeUndefined();
    expect(commands.error).toBeInstanceOf(OpenCodeV2UnsupportedError);

    const agents = await client.app.agents({ directory: "/w" });
    expect(agents.data).toBeUndefined();
    expect(agents.error).toBeInstanceOf(OpenCodeV2UnsupportedError);
  });

  test("scopes permission list and reply to the created session", async () => {
    const { adapter, calls } = adapterWithWire();
    const client = adapter.client;

    // Before a session exists, the listing stays empty and nothing is called.
    const before = await client.permission.list({ directory: "/w" });
    expect(before).toEqual({ data: [], error: undefined });
    expect(calls.sessionPermissionList).not.toHaveBeenCalled();

    await client.session.create({ directory: "/w" });

    const pending = await client.permission.list({ directory: "/w" });
    expect(pending.error).toBeUndefined();
    expect(calls.sessionPermissionList).toHaveBeenCalledWith("ses_new");
    expect((pending.data as Array<{ id: string }>).map((request) => request.id)).toEqual(["per_1"]);

    const reply = await client.permission.reply({
      requestID: "per_1",
      directory: "/w",
      reply: "once",
    });
    expect(reply.error).toBeUndefined();
    expect(calls.sessionPermissionReply).toHaveBeenCalledWith(
      "ses_new",
      "per_1",
      "once",
      undefined,
    );

    // A deny carries the user's message through to the v2 reply body.
    await client.permission.reply({
      requestID: "per_1",
      reply: "reject",
      message: "not allowed",
    });
    expect(calls.sessionPermissionReply).toHaveBeenLastCalledWith(
      "ses_new",
      "per_1",
      "reject",
      "not allowed",
    );
  });

  test("registers MCP servers over the experimental endpoints", async () => {
    const { adapter, calls } = adapterWithWire();
    const client = adapter.client;

    const ok = await client.mcp.add({
      directory: "/w",
      name: "probe",
      config: { type: "local", command: ["false"], environment: { P: "1" }, enabled: true },
    });
    expect(ok.error).toBeUndefined();
    // v1's enabled flag drops out when true (no inverted disabled flag).
    expect(calls.mcpAdd).toHaveBeenCalledWith("probe", {
      type: "local",
      command: ["false"],
      environment: { P: "1" },
    });
    // The add resolves v1's name-keyed server map from the listing.
    expect(ok.data).toEqual({ probe: { status: "pending" } });

    // A failed connection surfaces through the same v1 entry shape.
    calls.mcpList.mockResolvedValueOnce([
      { name: "probe", status: { status: "failed", error: "Connection closed" } },
    ]);
    const failed = await client.mcp.add({
      name: "probe",
      config: { type: "local", command: ["false"], enabled: false },
    });
    expect(failed.data).toEqual({ probe: { status: "failed", error: "Connection closed" } });
    // enabled=false inverts to disabled=true.
    expect(calls.mcpAdd).toHaveBeenLastCalledWith("probe", {
      type: "local",
      command: ["false"],
      disabled: true,
    });
  });

  test("rejects unverified operations with a named diagnostic", async () => {
    const { adapter } = adapterWithWire();
    const client = adapter.client;

    // Rejections, not sync throws: the adapter's .then/.catch chains must be
    // able to translate them like any API failure.
    const cases: Array<() => Promise<unknown>> = [
      () => client.session.update({ sessionID: "ses_a" }),
      () => client.session.summarize({ sessionID: "ses_a" }),
      () => client.session.command({ sessionID: "ses_a", command: "x", arguments: "" }),
      () => client.session.revert({ sessionID: "ses_a", messageID: "msg_1" }),
      () => client.permission.set({ directory: "/w", permission: [] }),
      () => client.question.list({ directory: "/w" }),
      () => client.provider.list({ directory: "/w" }),
    ];
    for (const [index, run] of cases.entries()) {
      const operation = [
        "session.update",
        "session.summarize",
        "session.command",
        "session.revert",
        "permission.set",
        "question.list",
        "provider.list",
      ][index];
      await expect(run(), `case ${operation}`).rejects.toThrow(OpenCodeV2UnsupportedError);
      await expect(run(), `case ${operation} message`).rejects.toThrow(
        new RegExp(`'${operation.replace(".", "\\.")}'`),
      );
    }
  });

  test("wires the event source over the shared wire client and process exit", async () => {
    const { calls } = wireWithCalls();
    let exitError: ((error: Error) => void) | undefined;
    const adapter = createOpenCodeV2Adapter({
      baseUrl: "http://127.0.0.1:1",
      password: "pw",
      processExit: new Promise<Error>((resolve) => {
        exitError = resolve;
      }),
      client: {
        subscribeEvents: (listener: V2EventListener) => {
          calls.listeners.push(listener);
          return () => undefined;
        },
      } as unknown as OpenCodeV2Client,
    });
    expect(adapter.eventSource).toBeInstanceOf(OpenCodeV2EventSource);

    const seen: Array<unknown> = [];
    await adapter.eventSource.ready();
    adapter.eventSource.subscribe((input) => seen.push(input));
    expect(calls.listeners.length).toBeGreaterThan(0);
    calls.listeners[calls.listeners.length - 1]?.({
      type: "session.execution.succeeded",
      data: { sessionID: "ses_a" },
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ type: "session.idle", properties: { sessionID: "ses_a" } });

    exitError?.(new Error("gone"));
    await new Promise((resolve) => setTimeout(resolve, 10));
    const exitEvent = seen[seen.length - 1] as { type?: string; error?: Error };
    expect(exitEvent.type).toBe("server-exited");
    expect(exitEvent.error?.message).toBe("gone");
  });
});
