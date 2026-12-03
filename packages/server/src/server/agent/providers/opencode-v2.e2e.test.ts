import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, vi } from "vitest";

import { createTestLogger } from "../../../test-utils/test-logger.js";
import { OpenCodeAgentClient } from "./opencode-agent.js";
import type {
  OpenCodeServerAcquisition,
  OpenCodeServerManagerLike,
} from "./opencode/server-manager.js";
import type { AgentStreamEvent } from "../agent-sdk-types.js";

/**
 * Zero-model end-to-end proof of the OpenCode 2.x session path: a fake 2.x
 * HTTP server speaking exactly the captured 2.3 protocol (Basic auth with the
 * serve password, /api/session create+list, prompt with the flattened text
 * body, interrupt, message reads, /api/event SSE) drives the adapter through
 * createSession → run → streamHistory. No opencode binary and no model.
 */
const V2_PASSWORD = "pw_v2_e2e";
const V2_AUTHORIZATION = `Basic ${Buffer.from(`opencode:${V2_PASSWORD}`).toString("base64")}`;
const SESSION_ID = "ses_e2e_1";
const CHILD_SESSION_ID = "ses_child_e2e";
const CHILD_TEXT = "child-ok";
const ASSISTANT_TEXT = "Hello from v2 bridge";

interface V2SessionPayload {
  id: string;
  projectID: string;
  location: { directory: string };
  time: { created: number; updated: number };
}

class FakeOpenCodeV2Server {
  readonly calls = {
    create: [] as Array<{ directory: string }>,
    prompts: [] as Array<{ sessionId: string; body: Record<string, unknown> }>,
    interrupts: [] as string[],
    messageReads: [] as string[],
    listReads: 0,
    modelSwitches: [] as Array<Record<string, unknown>>,
    agentSwitches: [] as Array<Record<string, unknown>>,
    permissionReplies: [] as Array<{
      requestId: string;
      decision: string;
      message?: string;
    }>,
    mcpRegistrations: [] as Array<{ name: string; config: Record<string, unknown> }>,
    unauthorized: 0,
  };
  sseConnections = 0;
  /** Off in the interrupt leg so the scripted turn never completes. */
  autoCompleteTurn = true;
  private readonly sseResponses = new Set<ServerResponse>();
  private server: Server | null = null;
  url = "";
  /** First prompt completes the turn; later prompts stay pending (interrupt leg). */
  private promptsServed = 0;
  private readonly session: V2SessionPayload = {
    id: SESSION_ID,
    projectID: "proj_e2e",
    location: { directory: "/workspace/v2-repo" },
    time: { created: 1, updated: 1 },
  };

  // The real list endpoint returns newest-first pages; the client reverses
  // the aggregate to chronological order.
  private readonly messages = [
    {
      id: "msg_asst_1",
      type: "assistant",
      agent: "build",
      model: { id: "free-model", providerID: "opencode" },
      time: { created: 1, completed: 2 },
      content: [{ type: "text", text: ASSISTANT_TEXT }],
      finish: "stop",
      cost: 0,
      tokens: { input: 1, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
    },
    { id: "msg_user_1", type: "user", payload: { text: "hello v2" }, time: { created: 1 } },
  ];

  private readonly childSession = {
    id: CHILD_SESSION_ID,
    parentID: SESSION_ID,
    projectID: "proj_e2e",
    title: "Return child-ok",
    agent: "general",
    model: { id: "free-model", providerID: "opencode" },
    location: { directory: "/workspace/v2-repo" },
    time: { created: 1, updated: 2 },
  };

  private readonly childMessages = [
    {
      id: "msg_child_asst",
      type: "assistant",
      agent: "general",
      model: { id: "free-model", providerID: "opencode" },
      time: { created: 1, completed: 2 },
      content: [{ type: "text", text: CHILD_TEXT }],
      finish: "stop",
      cost: 0,
      tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
    },
    { id: "msg_child_user", type: "user", payload: { text: "child task" }, time: { created: 1 } },
  ];

  private readonly catalogModels = [
    {
      modelID: "free-model",
      providerID: "opencode",
      name: "Free Model",
      enabled: true,
      capabilities: { tools: true, input: ["text"] },
      variants: [{ id: "high" }],
      limit: { context: 64000 },
    },
  ];
  private readonly catalogProviders = [{ id: "opencode", name: "OpenCode", activation: "enabled" }];
  private readonly catalogAgents = [
    { id: "build", name: "Build", mode: "primary", hidden: false, description: "Default agent" },
    { id: "plan", name: "Plan", mode: "primary", hidden: false, description: "Planning" },
    { id: "compaction", name: "Compaction", mode: "primary", hidden: true },
    { id: "explore", name: "Explore", mode: "subagent", hidden: false },
  ];

  async start(): Promise<void> {
    this.server = createServer((request, response) => {
      void this.handle(request, response);
    });
    await new Promise<void>((resolve) => {
      this.server?.listen(0, "127.0.0.1", resolve);
    });
    const address = this.server?.address() as AddressInfo;
    this.url = `http://127.0.0.1:${address.port}`;
  }

  async stop(): Promise<void> {
    for (const response of this.sseResponses) response.end();
    this.sseResponses.clear();
    await new Promise<void>((resolve) => {
      this.server?.close(() => resolve());
    });
  }

  emit(event: Record<string, unknown>): void {
    const payload = `data: ${JSON.stringify(event)}\n\n`;
    for (const response of this.sseResponses) response.write(payload);
  }

  private scriptTurn(sessionId: string): void {
    // Mirrors the captured 2.3 order: inbox admission, text deltas, usage,
    // execution success.
    this.emit({
      type: "session.inbox.enqueued",
      data: {
        inboxID: "msg_user_1",
        sessionID: sessionId,
        item: { type: "user", payload: { text: "hello v2" }, delivery: "steer" },
      },
    });
    this.emit({
      type: "session.text.delta",
      data: {
        sessionID: sessionId,
        assistantMessageID: "msg_asst_1",
        ordinal: 0,
        delta: "Hello from ",
      },
    });
    // A live-captured shell permission ask, mirroring the real 2.3 order
    // (tool call → permission.asked).
    this.emit({
      type: "permission.asked",
      data: {
        id: "per_e2e_1",
        sessionID: sessionId,
        action: "shell",
        resources: ["echo e2e"],
        save: ["echo *"],
        source: { type: "tool", messageID: "msg_asst_1", id: "chatcmpl-tool-1" },
      },
    });
    // A live-captured shell tool call, mirroring the real 2.3 order:
    // input.started (carries the tool name) → called (input) → success.
    this.emit({
      type: "session.tool.input.started",
      data: {
        sessionID: sessionId,
        assistantMessageID: "msg_asst_1",
        id: "chatcmpl-tool-1",
        name: "shell",
      },
    });
    this.emit({
      type: "session.tool.called",
      data: {
        sessionID: sessionId,
        assistantMessageID: "msg_asst_1",
        id: "chatcmpl-tool-1",
        input: { command: "echo e2e" },
        executed: false,
      },
    });
    this.emit({
      type: "session.tool.success",
      data: {
        sessionID: sessionId,
        assistantMessageID: "msg_asst_1",
        id: "chatcmpl-tool-1",
        content: [{ type: "text", text: "e2e\n" }],
        metadata: { status: "completed", exit: 0, truncated: false },
        executed: false,
      },
    });
    this.emit({
      type: "session.text.delta",
      data: {
        sessionID: sessionId,
        assistantMessageID: "msg_asst_1",
        ordinal: 0,
        delta: "v2 bridge",
      },
    });
    this.emit({
      type: "session.usage.updated",
      data: { sessionID: sessionId, cost: 0, tokens: {} },
    });
    this.emit({ type: "session.execution.succeeded", data: { sessionID: sessionId } });
  }

  /** Simulate a mid-stream cut: end every open SSE connection. */
  endEventStreams(): void {
    for (const response of this.sseResponses) response.end();
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.headers.authorization !== V2_AUTHORIZATION) {
      this.calls.unauthorized += 1;
      response.writeHead(401, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    const respondJson = (payload: unknown) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(payload));
    };
    const body = await readJsonBody(request);
    const handled = this.routeJson(
      request.method ?? "",
      request.url ?? "/",
      body,
      respondJson,
      response,
    );
    if (handled) return;
    if (request.method === "GET" && request.url === "/api/event") {
      response.writeHead(200, {
        "content-type": "text/event-stream",
        connection: "keep-alive",
      });
      // Monotonic connection count: sockets can linger after end(), so the
      // count never decreases — a reconnect is visible as an increment.
      this.sseConnections += 1;
      this.sseResponses.add(response);
      request.on("close", () => {
        this.sseResponses.delete(response);
      });
      return;
    }
    // Unknown paths answer like the 2.x SPA: 200 HTML, not JSON.
    response.writeHead(200, { "content-type": "text/html" });
    response.end("<!doctype html><html><body>web ui</body></html>");
  }

  /** The JSON API routes; returns false when nothing matched. */
  private routeJson(
    method: string,
    path: string,
    body: unknown,
    respondJson: (payload: unknown) => void,
    response: ServerResponse,
  ): boolean {
    if (method === "POST" && path === "/api/session") {
      this.calls.create.push({
        directory: String((body as { directory?: string })?.directory ?? ""),
      });
      respondJson({ data: this.session });
      return true;
    }
    if (method === "GET" && path === "/api/session") {
      this.calls.listReads += 1;
      respondJson({ data: [this.session, this.childSession] });
      return true;
    }
    if (this.routeSessionAction(method, path, body, respondJson, response)) {
      return true;
    }
    if (method === "PUT" && path === "/api/experimental/mcp/probe-mcp") {
      this.calls.mcpRegistrations.push({
        name: "probe-mcp",
        config: (body as { config: Record<string, unknown> }).config,
      });
      respondNoContent(response);
      return true;
    }
    if (method === "GET" && path === "/api/mcp") {
      respondJson({ data: [{ name: "probe-mcp", status: { status: "connected" } }] });
      return true;
    }
    if (method === "GET" && path === "/api/model") {
      respondJson({ data: this.catalogModels });
      return true;
    }
    if (method === "GET" && path === "/api/provider") {
      respondJson({ data: this.catalogProviders });
      return true;
    }
    if (method === "GET" && path === "/api/agent") {
      respondJson({ data: this.catalogAgents });
      return true;
    }
    if (method === "GET" && path === "/api/session/active") {
      // Live-probed shape: idle sessions are absent from the map.
      respondJson({ data: {} });
      return true;
    }
    return false;
  }

  /** The /api/session/{id}/... action routes. */
  private routeSessionAction(
    method: string,
    path: string,
    body: unknown,
    respondJson: (payload: unknown) => void,
    response: ServerResponse,
  ): boolean {
    if (method === "POST" && path === `/api/session/${SESSION_ID}/model`) {
      this.calls.modelSwitches.push(body as Record<string, unknown>);
      respondJson({ data: {} });
      return true;
    }
    if (method === "POST" && path === `/api/session/${SESSION_ID}/agent`) {
      this.calls.agentSwitches.push(body as Record<string, unknown>);
      respondJson({ data: {} });
      return true;
    }
    if (method === "POST" && path === `/api/session/${SESSION_ID}/prompt`) {
      this.calls.prompts.push({ sessionId: SESSION_ID, body: body as Record<string, unknown> });
      respondJson({ data: { admitted: true } });
      this.promptsServed += 1;
      if (this.promptsServed === 1 && this.autoCompleteTurn) {
        setImmediate(() => this.scriptTurn(SESSION_ID));
      }
      return true;
    }
    if (method === "POST" && path === `/api/session/${SESSION_ID}/interrupt`) {
      this.calls.interrupts.push(SESSION_ID);
      respondJson({ data: {} });
      return true;
    }
    if (method === "GET" && path === `/api/session/${SESSION_ID}/message`) {
      this.calls.messageReads.push(SESSION_ID);
      respondJson({ data: this.messages });
      return true;
    }
    if (method === "GET" && path === `/api/session/${CHILD_SESSION_ID}/message`) {
      this.calls.messageReads.push(CHILD_SESSION_ID);
      respondJson({ data: this.childMessages });
      return true;
    }
    if (method === "GET" && path === `/api/session/${SESSION_ID}/permission`) {
      respondJson({
        data: [
          {
            id: "per_e2e_1",
            sessionID: SESSION_ID,
            action: "shell",
            resources: ["echo e2e"],
          },
        ],
      });
      return true;
    }
    if (method === "POST" && path === `/api/session/${SESSION_ID}/permission/per_e2e_1/reply`) {
      this.calls.permissionReplies.push(body as { requestId?: string } & Record<string, unknown>);
      respondNoContent(response);
      return true;
    }
    return false;
  }
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }
  if (chunks.length === 0) return undefined;
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return undefined;
  }
}

function respondNoContent(response: ServerResponse): void {
  // The real 2.3 answers the switch and reply endpoints with 204 No Content.
  response.writeHead(204);
  response.end();
}

class FakeV2ServerManager implements OpenCodeServerManagerLike {
  releaseCount = 0;
  private readonly processExit = new Promise<Error>(() => undefined);

  constructor(private readonly serverUrl: string) {}

  private acquisition(): OpenCodeServerAcquisition {
    return {
      server: { port: 0, url: this.serverUrl, password: V2_PASSWORD },
      events: { ready: async () => undefined, subscribe: () => () => undefined },
      processExit: this.processExit,
      release: async () => {
        this.releaseCount += 1;
      },
    };
  }

  async acquireCurrent(): Promise<OpenCodeServerAcquisition> {
    return this.acquisition();
  }

  async acquireNew(): Promise<OpenCodeServerAcquisition> {
    return this.acquisition();
  }

  async acquireDedicated(): Promise<OpenCodeServerAcquisition> {
    return this.acquisition();
  }

  acquireExisting(url: string): OpenCodeServerAcquisition | null {
    return url === this.serverUrl ? this.acquisition() : null;
  }

  async shutdown(): Promise<void> {}
}

test("runs a full OpenCode 2.x turn through the v2 bridge", async () => {
  const fake = new FakeOpenCodeV2Server();
  await fake.start();
  const manager = new FakeV2ServerManager(fake.url);
  const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
    serverManager: manager,
  });

  const session = await client.createSession({
    provider: "opencode",
    cwd: "/workspace/v2-repo",
    model: "opencode/free-model",
  });
  try {
    expect(session.id).toBe(SESSION_ID);
    expect(fake.calls.create).toEqual([{ directory: "/workspace/v2-repo" }]);
    // The session constructor opens the SSE event stream before any prompt.
    await vi.waitFor(() => expect(fake.sseConnections).toBe(1));

    const events: AgentStreamEvent[] = [];
    const unsubscribe = session.subscribe((event) => events.push(event));
    const result = await session.run("hello v2");
    unsubscribe();

    // The bridge maps the v1 per-prompt model pin onto the v2 session model
    // switch, then flattens the text prompt and the client message id into
    // the verified v2 body.
    expect(fake.calls.modelSwitches).toEqual([
      { model: { id: "free-model", providerID: "opencode" } },
    ]);
    expect(fake.calls.agentSwitches).toEqual([]);
    expect(fake.calls.prompts).toEqual([
      {
        sessionId: SESSION_ID,
        body: { text: "hello v2", resume: true, id: expect.stringMatching(/^msg_/) },
      },
    ]);
    // v1 chunk semantics: deltas are fragments, so finalText is the LAST
    // chunk while the per-message chunks concatenate to the whole answer.
    expect(result.finalText).toBe("v2 bridge");
    const assistantChunks = result.timeline
      .filter((item) => item.type === "assistant_message")
      .map((item) => (item as { text?: string }).text)
      .join("");
    expect(assistantChunks).toBe(ASSISTANT_TEXT);
    // The scripted tool call lifecycle lands as a live tool timeline item.
    expect(result.timeline).toContainEqual(
      expect.objectContaining({
        type: "tool_call",
        callId: "chatcmpl-tool-1",
        name: "shell",
        status: "completed",
      }),
    );
    expect(
      events.some(
        (event) =>
          event.type === "timeline" &&
          (event as { item?: { type?: string } }).item?.type === "assistant_message",
      ),
    ).toBe(true);
    // The inbox admission surfaces the user echo in the live timeline.
    expect(
      events.some(
        (event) =>
          event.type === "timeline" &&
          (event as { item?: { type?: string; text?: string } }).item?.type === "user_message" &&
          (event as { item?: { text?: string } }).item?.text === "hello v2",
      ),
    ).toBe(true);
    expect(events.some((event) => event.type === "turn_completed")).toBe(true);

    // History composes the verified list + message reads.
    const history: AgentStreamEvent[] = [];
    for await (const event of session.streamHistory()) history.push(event);
    const historyText = JSON.stringify(history);
    expect(historyText).toContain("hello v2");
    expect(historyText).toContain(ASSISTANT_TEXT);
    expect(fake.calls.messageReads).toContain(SESSION_ID);

    // Unverified metadata surfaces degrade instead of erroring.
    await expect(session.getAvailableModes()).resolves.toEqual([]);
  } finally {
    await session.close();
  }

  expect(fake.calls.unauthorized).toBe(0);
  expect(manager.releaseCount).toBe(1);
  await fake.stop();
});

test("interrupts a pending v2 turn through the verified interrupt endpoint", async () => {
  const fake = new FakeOpenCodeV2Server();
  fake.autoCompleteTurn = false;
  await fake.start();
  const manager = new FakeV2ServerManager(fake.url);
  const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
    serverManager: manager,
  });

  const session = await client.createSession({
    provider: "opencode",
    cwd: "/workspace/v2-repo",
  });
  try {
    await vi.waitFor(() => expect(fake.sseConnections).toBe(1));
    // The second fake prompt never completes, so the turn stays running.
    const events: AgentStreamEvent[] = [];
    const unsubscribe = session.subscribe((event) => events.push(event));
    const runPromise = session.run("never finishes");
    await vi.waitFor(() => expect(fake.calls.prompts).toHaveLength(1));
    await session.interrupt();
    expect(fake.calls.interrupts).toEqual([SESSION_ID]);
    const result = await runPromise;
    unsubscribe();
    expect(result.finalText).toBe("");
    expect(
      events.some((event) => event.type === "turn_canceled"),
      "interrupt must cancel the pending v2 turn",
    ).toBe(true);
  } finally {
    await session.close();
  }
  await fake.stop();
});

test("serves the catalog over the v2 listings", async () => {
  const fake = new FakeOpenCodeV2Server();
  await fake.start();
  const manager = new FakeV2ServerManager(fake.url);
  const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
    serverManager: manager,
  });

  try {
    const catalog = await client.fetchCatalog({
      scope: "workspace",
      cwd: "/workspace/v2-repo",
      force: false,
    });
    expect(catalog.models.map((model) => model.id)).toEqual(["opencode/free-model"]);
    expect(catalog.models[0]?.thinkingOptions?.map((option) => option.id)).toEqual([
      "default",
      "high",
    ]);
    expect(catalog.models[0]?.metadata).toMatchObject({
      providerName: "OpenCode",
      contextWindowMaxTokens: 64000,
    });
    expect(catalog.credentialedModelIds).toEqual(["opencode/free-model"]);
    // Modes come from the selectable primary agents; hidden and subagent
    // entries stay out.
    expect(catalog.modes.map((mode) => mode.id).sort()).toEqual(["build", "plan"]);
    expect(manager.releaseCount).toBe(1);
  } finally {
    await fake.stop();
  }
});

test("surfaces a v2 permission ask and settles it through the reply endpoint", async () => {
  const fake = new FakeOpenCodeV2Server();
  await fake.start();
  const manager = new FakeV2ServerManager(fake.url);
  const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
    serverManager: manager,
  });

  const session = await client.createSession({
    provider: "opencode",
    cwd: "/workspace/v2-repo",
  });
  try {
    await vi.waitFor(() => expect(fake.sseConnections).toBe(1));
    const result = await session.run("hello v2");

    // The scripted permission.asked surfaces as a pending tool request with
    // the mapped shell title and command.
    const pending = session.getPendingPermissions();
    expect(pending.map((request) => request.id)).toEqual(["per_e2e_1"]);
    expect(pending[0]).toMatchObject({
      kind: "tool",
      title: "Run shell command",
      input: expect.objectContaining({ command: "echo e2e" }),
    });

    // Allowing it once drives the v2 reply endpoint with the session scope.
    await session.respondToPermission("per_e2e_1", { behavior: "allow" });
    expect(fake.calls.permissionReplies).toEqual([{ decision: "once" }]);
    expect(session.getPendingPermissions().map((request) => request.id)).toEqual([]);

    // The turn still completed with its answer text.
    expect(result.finalText).toBe("v2 bridge");
  } finally {
    await session.close();
  }
  await fake.stop();
});

test("attaches configured MCP servers through the experimental registration", async () => {
  const fake = new FakeOpenCodeV2Server();
  await fake.start();
  const manager = new FakeV2ServerManager(fake.url);
  const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
    serverManager: manager,
  });

  const session = await client.createSession({
    provider: "opencode",
    cwd: "/workspace/v2-repo",
    mcpServers: { "probe-mcp": { type: "stdio", command: "false" } },
  });
  try {
    await vi.waitFor(() => expect(fake.sseConnections).toBe(1));
    // The first turn registers the configured MCP server before prompting.
    const result = await session.run("hello v2");
    expect(fake.calls.mcpRegistrations).toEqual([
      { name: "probe-mcp", config: { type: "local", command: ["false"] } },
    ]);
    expect(fake.calls.prompts).toHaveLength(1);
    expect(result.finalText).toBe("v2 bridge");
  } finally {
    await session.close();
  }
  await fake.stop();
});

test("tracks a v2 child session through the subagent pipeline", async () => {
  const fake = new FakeOpenCodeV2Server();
  // Second prompt spawns a child: autoComplete completes it as a child turn.
  await fake.start();
  const manager = new FakeV2ServerManager(fake.url);
  const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
    serverManager: manager,
  });

  const session = await client.createSession({
    provider: "opencode",
    cwd: "/workspace/v2-repo",
  });
  const CHILD_ID = "ses_child_e2e";
  try {
    await vi.waitFor(() => expect(fake.sseConnections).toBe(1));
    const events: AgentStreamEvent[] = [];
    const unsubscribe = session.subscribe((event) => events.push(event));
    fake.autoCompleteTurn = false;
    const runPromise = session.run("spawn a child");
    await vi.waitFor(() => expect(fake.calls.prompts).toHaveLength(1));

    // A live-captured child session.created (task tool) with parent linkage.
    fake.emit({
      type: "session.created",
      data: {
        sessionID: CHILD_ID,
        slug: "mighty-comet",
        version: "2.3.0",
        projectID: "proj_e2e",
        location: { directory: "/workspace/v2-repo" },
        subpath: "",
        parentID: SESSION_ID,
        title: "Return child-ok",
        agent: "general",
      },
    });
    // The child streams its own answer text and completes its own turn.
    fake.emit({
      type: "session.text.delta",
      data: {
        sessionID: CHILD_ID,
        assistantMessageID: "msg_child_1",
        ordinal: 0,
        delta: "child-ok",
      },
    });
    fake.emit({ type: "session.execution.succeeded", data: { sessionID: CHILD_ID } });
    // The parent turn then completes.
    fake.emit({
      type: "session.text.delta",
      data: { sessionID: SESSION_ID, assistantMessageID: "msg_asst_1", ordinal: 0, delta: "done" },
    });
    fake.emit({ type: "session.execution.succeeded", data: { sessionID: SESSION_ID } });
    // Live-captured deletion shape: the child leaves the subagent pipeline.
    fake.emit({ type: "session.deleted", data: { sessionID: CHILD_ID } });

    const result = await runPromise;
    // The deletion event may still be draining through the serialized ingress
    // chain after the parent turn settles — wait for the removal.
    await vi.waitFor(() => {
      expect(
        events.some(
          (event) =>
            event.type === "provider_subagent" &&
            (event as { event?: { type?: string; id?: string } }).event?.type === "remove" &&
            (event as { event?: { id?: string } }).event?.id === CHILD_ID,
        ),
        "child session deletion must remove the subagent",
      ).toBe(true);
    });
    unsubscribe();
    expect(result.finalText).toBe("done");
    // The child session surfaces as a live subagent with the captured linkage.
    const subagentUpserts = events.filter(
      (event) =>
        event.type === "provider_subagent" &&
        (event as { event?: { type?: string; id?: string } }).event?.type === "upsert",
    );
    expect(
      subagentUpserts.some(
        (event) => (event as { event?: { id?: string } }).event?.id === CHILD_ID,
      ),
      "child session must be detected as a subagent",
    ).toBe(true);
    // The captured deletion removes the tracked child from the pipeline.
    expect(
      events.some(
        (event) =>
          event.type === "provider_subagent" &&
          (event as { event?: { type?: string; id?: string } }).event?.type === "remove" &&
          (event as { event?: { id?: string } }).event?.id === CHILD_ID,
      ),
      "child session deletion must remove the subagent",
    ).toBe(true);
  } finally {
    await session.close();
  }
  await fake.stop();
});

test("rehydrates the child answer text across a mid-child stream cut", async () => {
  const fake = new FakeOpenCodeV2Server();
  fake.autoCompleteTurn = false;
  await fake.start();
  const manager = new FakeV2ServerManager(fake.url);
  const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
    serverManager: manager,
  });

  const session = await client.createSession({
    provider: "opencode",
    cwd: "/workspace/v2-repo",
  });
  try {
    await vi.waitFor(() => expect(fake.sseConnections).toBe(1));
    const events: AgentStreamEvent[] = [];
    const unsubscribe = session.subscribe((event) => events.push(event));
    const runPromise = session.run("spawn a child");
    await vi.waitFor(() => expect(fake.calls.prompts).toHaveLength(1));

    // The child appears, streams PART of its answer, then the stream is cut
    // mid-child — exactly the live failure mode.
    fake.emit({
      type: "session.created",
      data: {
        sessionID: CHILD_SESSION_ID,
        slug: "mighty-comet",
        version: "2.3.0",
        projectID: "proj_e2e",
        location: { directory: "/workspace/v2-repo" },
        subpath: "",
        parentID: SESSION_ID,
        title: "Return child-ok",
        agent: "general",
      },
    });
    fake.emit({
      type: "session.text.delta",
      data: {
        sessionID: CHILD_SESSION_ID,
        assistantMessageID: "msg_child_asst",
        ordinal: 0,
        delta: "child-",
      },
    });
    fake.endEventStreams();
    // The source reconnects with backoff; a new connection increments the
    // monotonic counter. The child's REMAINING text streamed during the gap
    // and is lost — the reconnected stream only carries its completion.
    await vi.waitFor(() => expect(fake.sseConnections).toBe(2), undefined, { timeout: 3000 });
    // Any delivery announces the gap and triggers the repair, whose message
    // read still sees the partial child record (the child "has not finished"
    // yet), so the child is marked pending rehydration.
    fake.emit({ type: "session.usage.updated", data: { sessionID: SESSION_ID, cost: 0 } });
    await vi.waitFor(() => expect(fake.calls.messageReads).toContain(CHILD_SESSION_ID), undefined, {
      timeout: 3000,
    });
    // The child finishes live: the reconnected stream delivers its idle with
    // the completed record now readable — the pending rehydration replays the
    // full answer text.
    fake.childMessagesComplete = true;
    fake.emit({ type: "session.execution.succeeded", data: { sessionID: CHILD_SESSION_ID } });
    fake.emit({ type: "session.execution.succeeded", data: { sessionID: SESSION_ID } });

    const result = await runPromise;
    unsubscribe();
    expect(result.finalText).toBe("");
    // The child's answer text must survive the cut: the gap repair rehydrates
    // the child timeline from the parent-linked listing + message read.
    const childText = events
      .flatMap((event) => {
        if (
          event.type !== "provider_subagent" ||
          event.event.type !== "timeline" ||
          event.event.item.type !== "assistant_message"
        ) {
          return [];
        }
        return [event.event.item.text];
      })
      .join("");
    expect(childText).toContain(CHILD_TEXT);
    expect(fake.calls.messageReads).toContain(CHILD_SESSION_ID);
  } finally {
    await session.close();
  }
  await fake.stop();
});
