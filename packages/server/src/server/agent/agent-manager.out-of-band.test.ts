import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import { AgentManager } from "./agent-manager.js";
import { AgentStorage } from "./agent-storage.js";
import { startAgentRun } from "./agent-prompt.js";
import { cancelAgentRunCommand } from "./lifecycle-command.js";

test("Stop before native startup keeps the saved agent closed after the superseded request settles", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "openkals-stop-before-start-"));
  const logger = createTestLogger(),
    storage = new AgentStorage(path.join(cwd, "agents"), logger);
  const clients = createTestAgentClients({ holdTurnAfterStart: () => true });
  const create = clients.claude!.createSession.bind(clients.claude!);
  const start = vi.fn(async () => ({ turnId: "must-not-start" }));
  clients.claude!.createSession = async (...args) => {
    const session = await create(...args);
    session.hasUnsettledGoalWork = () => true;
    session.startTurn = start;
    return session;
  };
  const manager = new AgentManager({ clients, registry: storage, logger });
  const gate = Promise.withResolvers<void>();
  const invalidate = storage.invalidateRecoveryControl.bind(storage);
  let invalidations = 0;
  storage.invalidateRecoveryControl = async (id) => {
    if (++invalidations === 1) await gate.promise;
    await invalidate(id);
  };
  const authored: string[] = [];
  const unsubscribe = manager.subscribe(
    (event) => {
      if (
        event.type === "agent_stream" &&
        event.event.type === "timeline" &&
        event.event.item.type === "user_message"
      )
        authored.push(event.event.item.clientMessageId ?? "");
    },
    { replayState: false },
  );
  try {
    const agent = await manager.createAgent({ provider: "claude", cwd }, undefined, {
      workspaceId: undefined,
    });
    const stream = manager.streamAgent(agent.id, "Keep this request in history", {
      clientMessageId: "stopped-before-start",
    });
    const next = stream.next();
    const rejected = expect(next).rejects.toThrow("superseded");
    await expect(manager.cancelAgentRun(agent.id)).resolves.toEqual({ status: "settled" });
    gate.resolve();
    await rejected;
    await manager.flush();
    expect(start).not.toHaveBeenCalled();
    expect(manager.getAgent(agent.id)).toBeNull();
    expect(await storage.get(agent.id)).toMatchObject({ lastStatus: "closed" });
    expect(authored).toEqual(["stopped-before-start"]);
  } finally {
    unsubscribe();
    gate.resolve();
    await manager.flush();
    await rm(cwd, { recursive: true, force: true });
  }
});

test("a late native startup acknowledgement cannot revive an already closed goal worker", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "openkals-late-start-ack-"));
  const logger = createTestLogger(),
    storage = new AgentStorage(path.join(cwd, "agents"), logger);
  const clients = createTestAgentClients();
  const create = clients.claude!.createSession.bind(clients.claude!);
  const gate = Promise.withResolvers<{ turnId: string }>(),
    ready = Promise.withResolvers<void>();
  clients.claude!.createSession = async (...args) => {
    const session = await create(...args);
    session.hasUnsettledGoalWork = () => true;
    session.startTurn = async () => {
      ready.resolve();
      return gate.promise;
    };
    return session;
  };
  const manager = new AgentManager({ clients, registry: storage, logger });
  try {
    const agent = await manager.createAgent({ provider: "claude", cwd }, undefined, {
      workspaceId: undefined,
    });
    const stream = manager.streamAgent(agent.id, "Retain the pending request", {
      clientMessageId: "late-start-request",
    });
    const next = stream.next();
    const rejected = expect(next).rejects.toThrow("superseded");
    await ready.promise;
    await expect(manager.cancelAgentRun(agent.id)).resolves.toEqual({ status: "settled" });
    gate.resolve({ turnId: "late-start" });
    await rejected;
    await manager.flush();
    expect(manager.getAgent(agent.id)).toBeNull();
    expect(await storage.get(agent.id)).toMatchObject({ lastStatus: "closed" });
  } finally {
    gate.resolve({ turnId: "late-start" });
    await manager.flush();
    await rm(cwd, { recursive: true, force: true });
  }
});

test("Stop cancels queued prompt admission without interrupting a native turn that never started", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "openkals-stop-queued-admission-"));
  const logger = createTestLogger(),
    storage = new AgentStorage(path.join(cwd, "agents"), logger);
  const clients = createTestAgentClients(),
    create = clients.claude!.createSession.bind(clients.claude!);
  const start = vi.fn(async () => ({ turnId: "must-not-start" })),
    interrupt = vi.fn(async () => {
      throw Error("No native turn exists");
    });
  clients.claude!.createSession = async (...args) => {
    const session = await create(...args);
    session.startTurn = start;
    session.interrupt = interrupt;
    return session;
  };
  const manager = new AgentManager({
    clients,
    registry: storage,
    logger,
    rescueTimeouts: { interruptSessionMs: 10 },
  });
  const gate = Promise.withResolvers<void>();
  const invalidate = storage.invalidateRecoveryControl.bind(storage);
  let calls = 0;
  storage.invalidateRecoveryControl = async (id) => {
    if (++calls === 1) await gate.promise;
    await invalidate(id);
  };
  let agentId: string | undefined;
  try {
    const agent = await manager.createAgent({ provider: "claude", cwd }, undefined, {
      workspaceId: undefined,
    });
    agentId = agent.id;
    const stream = manager.streamAgent(agent.id, "Queued request");
    const next = stream.next();
    const rejected = expect(next).rejects.toThrow("superseded");
    await expect(manager.cancelAgentRun(agent.id)).resolves.toEqual({ status: "settled" });
    expect(manager.hasInFlightRun(agent.id)).toBe(false);
    expect(start).not.toHaveBeenCalled();
    expect(interrupt).not.toHaveBeenCalled();
    gate.resolve();
    await rejected;
    expect(manager.getAgent(agent.id)).toMatchObject({ lifecycle: "idle", lastError: undefined });
  } finally {
    gate.resolve();
    if (agentId) await manager.closeAgent(agentId);
    await manager.flush();
    await rm(cwd, { recursive: true, force: true });
  }
});

test("Stop keeps an unacknowledged native startup busy when its interrupt is refused", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "openkals-stop-native-admission-"));
  const logger = createTestLogger(),
    storage = new AgentStorage(path.join(cwd, "agents"), logger);
  const clients = createTestAgentClients(),
    create = clients.claude!.createSession.bind(clients.claude!);
  const gate = Promise.withResolvers<{ turnId: string }>(),
    ready = Promise.withResolvers<void>();
  const start = vi.fn(async () => {
      ready.resolve();
      return gate.promise;
    }),
    interrupt = vi.fn(async () => {
      throw Error("Native startup is not acknowledged");
    });
  clients.claude!.createSession = async (...args) => {
    const session = await create(...args);
    session.startTurn = start;
    session.interrupt = interrupt;
    return session;
  };
  const manager = new AgentManager({
    clients,
    registry: storage,
    logger,
    rescueTimeouts: { interruptSessionMs: 10 },
  });
  let agentId: string | undefined, stream: ReturnType<AgentManager["streamAgent"]> | undefined;
  try {
    const agent = await manager.createAgent({ provider: "claude", cwd }, undefined, {
      workspaceId: undefined,
    });
    agentId = agent.id;
    stream = manager.streamAgent(agent.id, "Already sent to native startup");
    const next = stream.next();
    await ready.promise;
    await expect(manager.cancelAgentRun(agent.id)).resolves.toEqual({ status: "refused" });
    expect(manager.hasInFlightRun(agent.id)).toBe(true);
    expect(start).toHaveBeenCalledOnce();
    expect(interrupt).toHaveBeenCalledOnce();
    gate.resolve({ turnId: "unconfirmed-start" });
    await expect(next).resolves.toMatchObject({
      value: { type: "turn_started", turnId: "unconfirmed-start" },
    });
    expect(manager.getAgent(agent.id)).toMatchObject({
      lifecycle: "running",
      activeForegroundTurnId: "unconfirmed-start",
    });
  } finally {
    gate.resolve({ turnId: "unconfirmed-start" });
    if (agentId) await manager.closeAgent(agentId);
    await stream?.return(undefined);
    await manager.flush();
    await rm(cwd, { recursive: true, force: true });
  }
});

test.each([
  { coworker: false, active: false },
  { coworker: true, active: false },
  { coworker: false, active: true },
  { coworker: true, active: true },
])(
  "Stop waits for the native goal worker to close (coworker=$coworker, active=$active)",
  async ({ coworker, active }) => {
    const cwd = await mkdtemp(path.join(tmpdir(), "openkals-idle-goal-stop-"));
    const logger = createTestLogger();
    const clients = createTestAgentClients({ holdTurnAfterStart: () => true });
    const client = clients.claude!;
    const create = client.createSession.bind(client);
    const gate = Promise.withResolvers<void>();
    const close = vi.fn(async () => gate.promise);
    client.createSession = async (...args) => {
      const session = await create(...args);
      session.hasUnsettledGoalWork = () => true;
      session.close = close;
      return session;
    };
    const manager = new AgentManager({
      clients,
      logger,
      registry: new AgentStorage(path.join(cwd, "agents"), logger),
    });
    let agentId: string | undefined;
    try {
      const agent = await manager.createAgent({ provider: "claude", cwd }, undefined, {
        workspaceId: undefined,
        labels: coworker ? { "openkals.coworker.run-id": "inactive-coworker" } : {},
      });
      agentId = agent.id;
      if (active) await startAgentRun(manager, agent.id, "Continue the retained goal", logger);
      expect(manager.hasInFlightRun(agent.id)).toBe(active);
      let settled = false;
      const stop = cancelAgentRunCommand({ agentManager: manager, logger }, agent.id).then(
        (result) => {
          settled = true;
          return result;
        },
      );
      await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
      expect(settled).toBe(false);
      const stopping = await new AgentStorage(path.join(cwd, "agents"), logger).get(agent.id);
      expect(stopping?.persistence?.metadata?.runtimeCleanupUnconfirmed).toBe(true);
      gate.resolve();
      expect((await stop).cancelled).toBe(true);
      expect(manager.getAgent(agent.id)).toBeNull();
      await manager.flush();
      const stored = await new AgentStorage(path.join(cwd, "agents"), logger).get(agent.id);
      expect(stored?.lastStatus).toBe("closed");
      expect(stored?.archivedAt).toBeUndefined();
      expect(stored?.persistence?.metadata?.runtimeCleanupUnconfirmed).not.toBe(true);
    } finally {
      gate.resolve();
      if (agentId && manager.getAgent(agentId)?.session) await manager.closeAgent(agentId);
      await manager.flush();
      await rm(cwd, { recursive: true, force: true });
    }
  },
);

test("turn interruption for replacement preserves a goal-capable session", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "openkals-goal-interrupt-"));
  const logger = createTestLogger();
  const clients = createTestAgentClients({ holdTurnAfterStart: () => true });
  const create = clients.claude!.createSession.bind(clients.claude!);
  const close = vi.fn();
  clients.claude!.createSession = async (...args) => {
    const session = await create(...args);
    const originalClose = session.close.bind(session);
    session.hasUnsettledGoalWork = () => true;
    session.close = async () => {
      close();
      await originalClose();
    };
    return session;
  };
  const manager = new AgentManager({ clients, logger });
  let agentId: string | undefined;
  try {
    const agent = await manager.createAgent({ provider: "claude", cwd }, undefined, {
      workspaceId: undefined,
    });
    agentId = agent.id;
    await startAgentRun(manager, agent.id, "Keep the original goal", logger);
    expect(await manager.cancelAgentRun(agent.id, "interrupt")).toEqual({ status: "settled" });
    expect(manager.getAgent(agent.id)?.session).toBe(agent.session);
    expect(close).not.toHaveBeenCalled();
  } finally {
    if (agentId) await manager.closeAgent(agentId);
    await manager.flush();
    await rm(cwd, { recursive: true, force: true });
  }
});

test("a failed native goal Stop reports refusal and retains cleanup uncertainty after storage restart", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "openkals-goal-stop-uncertain-"));
  const logger = createTestLogger();
  const clients = createTestAgentClients();
  const create = clients.claude!.createSession.bind(clients.claude!);
  clients.claude!.createSession = async (...args) => {
    const session = await create(...args);
    session.hasUnsettledGoalWork = () => true;
    session.close = async () => {
      throw new Error("Native goal worker shutdown was not acknowledged");
    };
    return session;
  };
  const directory = path.join(cwd, "agents");
  const manager = new AgentManager({
    clients,
    logger,
    registry: new AgentStorage(directory, logger),
  });
  try {
    const agent = await manager.createAgent({ provider: "claude", cwd }, undefined, {
      workspaceId: undefined,
    });
    expect(await manager.cancelAgentRun(agent.id)).toEqual({ status: "refused" });
    await manager.flush();
    expect(await new AgentStorage(directory, logger).get(agent.id)).toMatchObject({
      lastStatus: "closed",
      persistence: { metadata: { runtimeCleanupUnconfirmed: true } },
    });
  } finally {
    await manager.flush();
    await rm(cwd, { recursive: true, force: true });
  }
});

test.each([false, true])(
  "persists quiet native-goal ownership before acknowledging an OOB request (failure=%s)",
  async (fail) => {
    const cwd = await mkdtemp(path.join(tmpdir(), "openkals-native-goal-durable-"));
    const logger = createTestLogger();
    const clients = createTestAgentClients();
    const client = clients.claude!;
    const create = client.createSession.bind(client);
    client.createSession = async (...args) => {
      const session = await create(...args);
      const describe = session.describePersistence.bind(session);
      let unsettled = false;
      session.describePersistence = () => {
        const handle = describe();
        return handle
          ? { ...handle, metadata: { ...handle.metadata, factoryNativeGoalUnsettled: unsettled } }
          : null;
      };
      session.tryHandleOutOfBand = () => ({
        run: async () => {
          unsettled = true;
          if (fail) throw new Error("Native update outcome unknown");
        },
      });
      return session;
    };
    const directory = path.join(cwd, "agents");
    const storage = new AgentStorage(directory, logger);
    const manager = new AgentManager({ clients, logger, registry: storage });
    let agentId: string | undefined;
    try {
      const agent = await manager.createAgent({ provider: "claude", cwd }, undefined, {
        workspaceId: undefined,
      });
      agentId = agent.id;
      const pending = startAgentRun(manager, agent.id, "/goal test", logger);
      if (fail) await expect(pending).rejects.toThrow("Native update outcome unknown");
      else await pending;
      const record = await new AgentStorage(directory, logger).get(agent.id);
      expect(record?.persistence?.metadata?.factoryNativeGoalUnsettled).toBe(true);
      expect(record?.lastStatus).toBe("idle");
    } finally {
      if (agentId) await manager.closeAgent(agentId);
      await manager.flush();
      await rm(cwd, { recursive: true, force: true });
    }
  },
);

test("a failed out-of-band goal rejects the request and retains its timeline error", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "openkals-goal-error-"));
  const logger = createTestLogger();
  const clients = createTestAgentClients();
  const client = clients.claude!;
  const create = client.createSession.bind(client);
  const failure = new Error("Claude Code process terminated by signal SIGKILL");
  client.createSession = async (...args) => {
    const session = await create(...args);
    session.tryHandleOutOfBand = () => ({
      async run() {
        throw failure;
      },
    });
    return session;
  };
  const manager = new AgentManager({ clients, logger });
  let agentId: string | undefined;
  try {
    const agent = await manager.createAgent({ provider: "claude", cwd }, undefined, {
      workspaceId: undefined,
    });
    agentId = agent.id;
    await expect(
      startAgentRun(manager, agent.id, "/goal Return JSON", logger, {
        runOptions: { clientMessageId: "goal-request" },
      }),
    ).rejects.toBe(failure);
    expect(manager.hasInFlightRun(agent.id)).toBe(false);
    expect(manager.getAgent(agent.id)?.activeForegroundTurnId).toBeNull();
    expect(
      manager.fetchTimeline(agent.id, { direction: "tail", limit: 10 }).rows.map((row) => row.item),
    ).toEqual([
      { type: "user_message", text: "/goal Return JSON", clientMessageId: "goal-request" },
      { type: "assistant_message", text: `[Error] ${failure.message}` },
    ]);
  } finally {
    if (agentId) await manager.closeAgent(agentId);
    await manager.flush();
    await rm(cwd, { recursive: true, force: true });
  }
});

test("a failed goal command leaves an existing foreground turn running", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "openkals-active-goal-error-"));
  const logger = createTestLogger();
  const clients = createTestAgentClients({ holdTurnAfterStart: () => true });
  const client = clients.claude!;
  const create = client.createSession.bind(client);
  const failure = new Error("Goal update refused");
  client.createSession = async (...args) => {
    const session = await create(...args);
    session.tryHandleOutOfBand = (prompt) =>
      typeof prompt === "string" && prompt.startsWith("/goal")
        ? {
            async run() {
              throw failure;
            },
          }
        : null;
    return session;
  };
  const manager = new AgentManager({ clients, logger });
  let agentId: string | undefined;
  try {
    const agent = await manager.createAgent({ provider: "claude", cwd }, undefined, {
      workspaceId: undefined,
    });
    agentId = agent.id;
    await startAgentRun(manager, agent.id, "Keep working", logger);
    await vi.waitFor(() =>
      expect(manager.getAgent(agent.id)?.activeForegroundTurnId).toBeTypeOf("string"),
    );
    const turnId = manager.getAgent(agent.id)?.activeForegroundTurnId;
    await expect(
      startAgentRun(manager, agent.id, "/goal Change goal", logger, { replaceRunning: true }),
    ).rejects.toBe(failure);
    expect(manager.getAgent(agent.id)?.activeForegroundTurnId).toBe(turnId);
    expect(manager.hasInFlightRun(agent.id)).toBe(true);
  } finally {
    if (agentId) await manager.closeAgent(agentId);
    await manager.flush();
    await rm(cwd, { recursive: true, force: true });
  }
});
