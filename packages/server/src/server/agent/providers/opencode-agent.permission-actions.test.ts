import { describe, expect, test, vi } from "vitest";

import { createTestLogger } from "../../../test-utils/test-logger.js";
import type { AgentStreamEvent } from "../agent-sdk-types.js";
import { OpenCodeAgentClient } from "./opencode-agent.js";
import {
  idleEvent,
  TestOpenCodeClient,
  TestOpenCodeHarness,
} from "./opencode/test-utils/test-opencode-harness.js";

function mockOpenCodeClient(events: unknown[]) {
  const runtime = new TestOpenCodeHarness();
  const openCodeClient = new TestOpenCodeClient();
  openCodeClient.sessionPromptAsyncEvents = events;
  runtime.enqueueClient(openCodeClient);

  return { openCodeClient, runtime };
}

function toolPermissionEvent() {
  return {
    type: "permission.asked",
    properties: {
      id: "permission-1",
      sessionID: "session-1",
      permission: "external_directory",
      patterns: ["/tmp/outside/*"],
      metadata: {
        reason: "Inspect files outside the project",
      },
    },
  };
}

function questionPermissionEvent(): unknown {
  return {
    type: "question.asked",
    properties: {
      id: "question-1",
      sessionID: "session-1",
      questions: [{ question: "Proceed?", header: "Decision", options: [] }],
    },
  };
}

function resolvedPermissions(events: AgentStreamEvent[]): AgentStreamEvent[] {
  return events.filter((event) => event.type === "permission_resolved");
}

function createDeferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

describe("OpenCode permission actions", () => {
  test("allow always sends OpenCode's always reply", async () => {
    const { openCodeClient, runtime } = mockOpenCodeClient([toolPermissionEvent(), idleEvent()]);
    openCodeClient.permissionReplyResponse = { data: true };
    const events: AgentStreamEvent[] = [];
    const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
      serverManager: runtime,
      createClient: runtime.createClient,
    });
    const session = await client.createSession({
      provider: "opencode",
      cwd: "/tmp/project",
      modeId: "build",
    });
    session.subscribe((event) => events.push(event));

    await session.run("Inspect outside files");
    const permission = session.getPendingPermissions()[0]!;
    await session.respondToPermission(permission.id, {
      behavior: "allow",
      selectedActionId: "allow_always",
    });

    expect(openCodeClient.calls.permissionReply).toEqual([
      {
        requestID: "permission-1",
        directory: "/tmp/project",
        reply: "always",
      },
    ]);
    expect(session.getPendingPermissions()).toEqual([]);
    expect(resolvedPermissions(events)).toEqual([
      {
        type: "permission_resolved",
        provider: "opencode",
        requestId: "permission-1",
        resolution: { behavior: "allow", selectedActionId: "allow_always" },
      },
    ]);

    await session.close();
  });

  test("plain allow keeps the backward-compatible once reply", async () => {
    const { openCodeClient, runtime } = mockOpenCodeClient([toolPermissionEvent(), idleEvent()]);
    const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
      serverManager: runtime,
      createClient: runtime.createClient,
    });
    const session = await client.createSession({
      provider: "opencode",
      cwd: "/tmp/project",
      modeId: "build",
    });

    await session.run("Inspect outside files");
    const permission = session.getPendingPermissions()[0]!;
    await session.respondToPermission(permission.id, {
      behavior: "allow",
    });

    expect(openCodeClient.calls.permissionReply).toEqual([
      {
        requestID: "permission-1",
        directory: "/tmp/project",
        reply: "once",
      },
    ]);
    expect(session.getPendingPermissions()).toEqual([]);

    await session.close();
  });

  test("tool Deny emits the exact confirmed denial once", async () => {
    const { openCodeClient, runtime } = mockOpenCodeClient([toolPermissionEvent(), idleEvent()]);
    const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
      serverManager: runtime,
      createClient: runtime.createClient,
    });
    const session = await client.createSession({ provider: "opencode", cwd: "/tmp/project" });
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    await session.run("Inspect outside files");

    const response = { behavior: "deny", message: "Denied by user" } as const;
    await session.respondToPermission("permission-1", response);

    expect(openCodeClient.calls.permissionReply).toEqual([
      {
        requestID: "permission-1",
        directory: "/tmp/project",
        reply: "reject",
        message: "Denied by user",
      },
    ]);
    expect(resolvedPermissions(events)).toEqual([
      {
        type: "permission_resolved",
        provider: "opencode",
        requestId: "permission-1",
        resolution: response,
      },
    ]);
    expect(session.getPendingPermissions()).toEqual([]);
    await session.close();
  });

  test.each([
    { name: "reject", response: { behavior: "deny" } as const, call: "questionReject" as const },
    {
      name: "reply",
      response: { behavior: "allow", updatedInput: { answers: { Decision: "Proceed" } } } as const,
      call: "questionReply" as const,
    },
  ])("question $name emits the confirmed response", async ({ response, call }) => {
    const { openCodeClient, runtime } = mockOpenCodeClient([
      questionPermissionEvent(),
      idleEvent(),
    ]);
    const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
      serverManager: runtime,
      createClient: runtime.createClient,
    });
    const session = await client.createSession({ provider: "opencode", cwd: "/tmp/project" });
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    await session.run("Choose an option");

    await session.respondToPermission("question-1", response);

    expect(openCodeClient.calls[call]).toHaveLength(1);
    expect(resolvedPermissions(events)).toEqual([
      {
        type: "permission_resolved",
        provider: "opencode",
        requestId: "question-1",
        resolution: response,
      },
    ]);
    expect(session.getPendingPermissions()).toEqual([]);
    await session.close();
  });

  test.each([
    {
      name: "error envelope",
      envelope: { error: { message: "secret provider detail" }, data: true },
    },
    { name: "false data", envelope: { data: false } },
    { name: "missing data", envelope: {} },
  ])("tool $name retains the pending request without a resolution", async ({ envelope }) => {
    const { openCodeClient, runtime } = mockOpenCodeClient([toolPermissionEvent(), idleEvent()]);
    openCodeClient.permissionReplyResponse = envelope;
    const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
      serverManager: runtime,
      createClient: runtime.createClient,
    });
    const session = await client.createSession({ provider: "opencode", cwd: "/tmp/project" });
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    await session.run("Inspect outside files");

    await expect(session.respondToPermission("permission-1", { behavior: "deny" })).rejects.toThrow(
      "OpenCode permission response was not confirmed",
    );
    expect(session.getPendingPermissions().map((permission) => permission.id)).toEqual([
      "permission-1",
    ]);
    expect(resolvedPermissions(events)).toEqual([]);
    await session.close();
  });

  test("a thrown SDK reply keeps the request pending without exposing provider text", async () => {
    const { openCodeClient, runtime } = mockOpenCodeClient([toolPermissionEvent(), idleEvent()]);
    openCodeClient.permissionReplyImplementation = async () => {
      throw new Error("secret provider detail");
    };
    const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
      serverManager: runtime,
      createClient: runtime.createClient,
    });
    const session = await client.createSession({ provider: "opencode", cwd: "/tmp/project" });
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    await session.run("Inspect outside files");

    await expect(session.respondToPermission("permission-1", { behavior: "deny" })).rejects.toThrow(
      "OpenCode permission response was not confirmed",
    );
    expect(session.getPendingPermissions().map((permission) => permission.id)).toEqual([
      "permission-1",
    ]);
    expect(resolvedPermissions(events)).toEqual([]);
    await session.close();
  });

  test.each([
    {
      name: "reject error envelope",
      response: { behavior: "deny" } as const,
      field: "questionRejectResponse" as const,
      envelope: { error: { message: "secret provider detail" }, data: true },
    },
    {
      name: "reject missing data",
      response: { behavior: "deny" } as const,
      field: "questionRejectResponse" as const,
      envelope: {},
    },
    {
      name: "reply false data",
      response: { behavior: "allow" } as const,
      field: "questionReplyResponse" as const,
      envelope: { data: false },
    },
  ])("question $name retains the pending request", async ({ response, field, envelope }) => {
    const { openCodeClient, runtime } = mockOpenCodeClient([
      questionPermissionEvent(),
      idleEvent(),
    ]);
    openCodeClient[field] = envelope;
    const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
      serverManager: runtime,
      createClient: runtime.createClient,
    });
    const session = await client.createSession({ provider: "opencode", cwd: "/tmp/project" });
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    await session.run("Choose an option");

    await expect(session.respondToPermission("question-1", response)).rejects.toThrow(
      "OpenCode permission response was not confirmed",
    );
    expect(session.getPendingPermissions().map((permission) => permission.id)).toEqual([
      "question-1",
    ]);
    expect(resolvedPermissions(events)).toEqual([]);
    await session.close();
  });

  test("failed auto-approval presents the tool permission instead of dropping it", async () => {
    const { openCodeClient, runtime } = mockOpenCodeClient([toolPermissionEvent()]);
    openCodeClient.permissionReplyResponse = { error: { message: "secret provider detail" } };
    const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
      serverManager: runtime,
      createClient: runtime.createClient,
    });
    const session = await client.createSession({
      provider: "opencode",
      cwd: "/tmp/project",
      featureValues: { auto_accept: true },
    });
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    await session.startTurn("Inspect outside files");
    await vi.waitFor(() => expect(session.getPendingPermissions()).toHaveLength(1));

    expect(openCodeClient.calls.permissionReply).toEqual([
      { requestID: "permission-1", directory: "/tmp/project", reply: "once" },
    ]);
    expect(session.getPendingPermissions().map((permission) => permission.id)).toEqual([
      "permission-1",
    ]);
    expect(events.filter((event) => event.type === "permission_requested")).toHaveLength(1);
    expect(resolvedPermissions(events)).toEqual([]);

    const reconciled = createDeferred<void>();
    openCodeClient.permissionListResponse = { data: [] };
    openCodeClient.questionListResponse = { data: [] };
    openCodeClient.sessionStatusImplementation = async () => {
      reconciled.resolve();
      return { data: { "session-1": { type: "busy" } } };
    };
    openCodeClient.emitEvent({ type: "reconnected" });
    await reconciled.promise;
    expect(session.getPendingPermissions().map((permission) => permission.id)).toEqual([
      "permission-1",
    ]);
    expect(resolvedPermissions(events)).toEqual([]);
    await session.close();
  });

  test("confirmed auto-approval ignores raw and list replays without a phantom card", async () => {
    const { openCodeClient, runtime } = mockOpenCodeClient([toolPermissionEvent()]);
    const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
      serverManager: runtime,
      createClient: runtime.createClient,
    });
    const session = await client.createSession({
      provider: "opencode",
      cwd: "/tmp/project",
      featureValues: { auto_accept: true },
    });
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    await session.startTurn("Inspect outside files");
    await vi.waitFor(() => expect(openCodeClient.calls.permissionReply).toHaveLength(1));
    expect(session.getPendingPermissions()).toEqual([]);
    expect(events.filter((event) => event.type === "permission_requested")).toEqual([]);

    // A second reply would fail; the first confirmed approval must remain final.
    openCodeClient.permissionReplyResponse = { error: { message: "not found" } };
    const reconciled = createDeferred<void>();
    openCodeClient.permissionListResponse = { data: [toolPermissionEvent().properties] };
    openCodeClient.sessionStatusImplementation = async () => {
      reconciled.resolve();
      return { data: { "session-1": { type: "busy" } } };
    };
    openCodeClient.emitEvent({ type: "reconnected" });
    await reconciled.promise;
    expect(openCodeClient.calls.permissionReply).toHaveLength(1);
    expect(session.getPendingPermissions()).toEqual([]);

    openCodeClient.emitEvent(toolPermissionEvent());
    openCodeClient.emitEvent(idleEvent());
    await vi.waitFor(() =>
      expect(events).toContainEqual(expect.objectContaining({ type: "turn_completed" })),
    );
    expect(openCodeClient.calls.permissionReply).toHaveLength(1);
    expect(session.getPendingPermissions()).toEqual([]);
    expect(events.filter((event) => event.type === "permission_requested")).toEqual([]);
    expect(resolvedPermissions(events)).toEqual([]);
    await session.close();
  });

  test("an unconfirmed Deny survives empty-list reconciliation until a confirmed retry", async () => {
    const { openCodeClient, runtime } = mockOpenCodeClient([toolPermissionEvent()]);
    const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
      serverManager: runtime,
      createClient: runtime.createClient,
    });
    const session = await client.createSession({ provider: "opencode", cwd: "/tmp/project" });
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    await session.startTurn("Inspect outside files");
    await vi.waitFor(() => expect(session.getPendingPermissions()).toHaveLength(1));

    openCodeClient.permissionReplyResponse = { error: { message: "secret provider detail" } };
    await expect(session.respondToPermission("permission-1", { behavior: "deny" })).rejects.toThrow(
      "OpenCode permission response was not confirmed",
    );
    const reconciled = createDeferred<void>();
    openCodeClient.permissionListResponse = { data: [] };
    openCodeClient.questionListResponse = { data: [] };
    openCodeClient.sessionStatusImplementation = async () => {
      reconciled.resolve();
      return { data: { "session-1": { type: "busy" } } };
    };
    openCodeClient.emitEvent({ type: "reconnected" });
    await reconciled.promise;
    expect(session.getPendingPermissions().map((permission) => permission.id)).toEqual([
      "permission-1",
    ]);
    expect(resolvedPermissions(events)).toEqual([]);

    openCodeClient.permissionReplyResponse = { data: true };
    await session.respondToPermission("permission-1", { behavior: "deny" });
    expect(session.getPendingPermissions()).toEqual([]);
    expect(resolvedPermissions(events)).toEqual([
      {
        type: "permission_resolved",
        provider: "opencode",
        requestId: "permission-1",
        resolution: { behavior: "deny" },
      },
    ]);
    await session.close();
  });

  test("reconciliation cannot turn an in-flight Deny into Allow or restore a settled request", async () => {
    const { openCodeClient, runtime } = mockOpenCodeClient([toolPermissionEvent()]);
    const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
      serverManager: runtime,
      createClient: runtime.createClient,
    });
    const session = await client.createSession({ provider: "opencode", cwd: "/tmp/project" });
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    await session.startTurn("Inspect outside files");
    await vi.waitFor(() => expect(session.getPendingPermissions()).toHaveLength(1));

    const replyStarted = createDeferred<void>();
    const settleReply = createDeferred<{ data: true }>();
    openCodeClient.permissionReplyImplementation = async () => {
      replyStarted.resolve();
      return await settleReply.promise;
    };
    const denial = session.respondToPermission("permission-1", { behavior: "deny" });
    await replyStarted.promise;
    await expect(session.respondToPermission("permission-1", { behavior: "deny" })).rejects.toThrow(
      "OpenCode permission response is already in progress",
    );

    const reconciledWhilePending = createDeferred<void>();
    openCodeClient.permissionListResponse = { data: [] };
    openCodeClient.questionListResponse = { data: [] };
    openCodeClient.sessionStatusImplementation = async () => {
      reconciledWhilePending.resolve();
      return { data: { "session-1": { type: "busy" } } };
    };
    openCodeClient.emitEvent({ type: "reconnected" });
    await reconciledWhilePending.promise;
    expect(session.getPendingPermissions().map((permission) => permission.id)).toEqual([
      "permission-1",
    ]);
    expect(resolvedPermissions(events)).toEqual([]);

    settleReply.resolve({ data: true });
    await denial;
    expect(resolvedPermissions(events)).toEqual([
      {
        type: "permission_resolved",
        provider: "opencode",
        requestId: "permission-1",
        resolution: { behavior: "deny" },
      },
    ]);

    const reconciledWithStaleList = createDeferred<void>();
    openCodeClient.permissionListResponse = { data: [toolPermissionEvent().properties] };
    openCodeClient.sessionStatusImplementation = async () => {
      reconciledWithStaleList.resolve();
      return { data: { "session-1": { type: "busy" } } };
    };
    openCodeClient.emitEvent({ type: "reconnected" });
    await reconciledWithStaleList.promise;
    expect(session.getPendingPermissions()).toEqual([]);
    expect(resolvedPermissions(events)).toHaveLength(1);

    // A raw SSE replay is as stale as a list replay: request IDs are session-unique.
    openCodeClient.emitEvent(toolPermissionEvent());
    openCodeClient.emitEvent(idleEvent());
    await vi.waitFor(() =>
      expect(events).toContainEqual(expect.objectContaining({ type: "turn_completed" })),
    );
    expect(session.getPendingPermissions()).toEqual([]);
    expect(events.filter((event) => event.type === "permission_requested")).toHaveLength(1);
    expect(resolvedPermissions(events)).toHaveLength(1);
    await session.close();
  });
});
