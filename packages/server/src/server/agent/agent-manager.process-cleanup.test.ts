import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import { AgentManager } from "./agent-manager.js";
import { AgentStorage } from "./agent-storage.js";
import { ensureAgentLoaded } from "./agent-loading.js";
import { PiRpcAgentClient } from "./providers/pi/agent.js";
import { FakePi } from "./providers/pi/test-utils/fake-pi.js";

test("a failed provider close persists cleanup facts captured during teardown", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "openkals-close-fence-"));
  const logger = createTestLogger();
  const clients = createTestAgentClients();
  const create = clients.claude!.createSession.bind(clients.claude!);
  clients.claude!.createSession = async (...args) => {
    const session = await create(...args);
    const describe = session.describePersistence.bind(session);
    let unconfirmed = false;
    session.describePersistence = () => {
      const original = describe();
      return (
        original && {
          ...original,
          metadata: { ...original.metadata, runtimeCleanupUnconfirmed: unconfirmed },
        }
      );
    };
    session.close = async () => {
      unconfirmed = true;
      throw new Error("controlled process cleanup uncertainty");
    };
    return session;
  };
  const storagePath = path.join(cwd, "agents");
  const storage = new AgentStorage(storagePath, logger);
  const manager = new AgentManager({ clients, registry: storage, logger });
  try {
    const agent = await manager.createAgent(
      { provider: "claude", cwd, model: "claude-haiku-4-5" },
      undefined,
      { workspaceId: undefined },
    );
    await expect(manager.closeAgent(agent.id)).rejects.toThrow(
      "controlled process cleanup uncertainty",
    );
    await manager.flush();
    await storage.flush();
    const record = await new AgentStorage(storagePath, logger).get(agent.id);
    expect(record).toMatchObject({
      lastStatus: "closed",
      config: { model: "claude-haiku-4-5" },
      persistence: { metadata: { runtimeCleanupUnconfirmed: true } },
    });
  } finally {
    await manager.flush();
    await storage.flush();
    await rm(cwd, { recursive: true, force: true });
  }
});

test("Pi owner uncertainty survives archive, clearing the display error and storage restart", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "openkals-pi-fence-storage-"));
  const logger = createTestLogger();
  const runtime = new FakePi();
  const client = new PiRpcAgentClient({ logger, runtime });
  const storagePath = path.join(cwd, "agents");
  const storage = new AgentStorage(storagePath, logger);
  const manager = new AgentManager({ clients: { pi: client }, registry: storage, logger });
  let restarted: AgentManager | undefined;
  try {
    const agent = await manager.createAgent(
      { provider: "pi", cwd, model: "fixture/cheap" },
      undefined,
      {
        workspaceId: "workspace-pi-owner-proof",
        labels: {
          "openkals.factory.id": "factory-pi-proof",
          "openkals.factory.station": "implementation",
          "openkals.factory.generation": "1",
        },
      },
    );
    runtime.latestSession().emit({ type: "process_exit", error: "Controlled Pi owner exit" });
    await vi.waitFor(() => {
      expect(manager.getAgent(agent.id)?.lifecycle).toBe("error");
      expect(manager.getAgent(agent.id)?.persistence?.metadata?.runtimeCleanupUnconfirmed).toBe(
        true,
      );
    });
    await expect(manager.archiveAgent(agent.id)).rejects.toThrow(/Pi tool cleanup is unconfirmed/);
    await manager.flush();
    await storage.flush();
    const archived = await new AgentStorage(storagePath, logger).get(agent.id);
    expect(archived?.archivedAt).toBeTypeOf("string");
    expect(archived?.persistence?.metadata?.runtimeCleanupUnconfirmed).toBe(true);
    if (!archived) throw new Error("Missing archived Pi fixture");
    const { lastError: _lastError, ...cleared } = archived;
    await storage.upsert(cleared);
    await storage.flush();
    const restoredStorage = new AgentStorage(storagePath, logger);
    const restoredRuntime = new FakePi();
    const restoredClient = new PiRpcAgentClient({ logger, runtime: restoredRuntime });
    restarted = new AgentManager({
      clients: { pi: restoredClient },
      registry: restoredStorage,
      logger,
    });
    await expect(
      ensureAgentLoaded(agent.id, {
        agentManager: restarted,
        agentStorage: restoredStorage,
        logger,
      }),
    ).rejects.toThrow(/Pi tool cleanup is unconfirmed/);
    expect(restoredRuntime.recordedLaunches).toHaveLength(0);
    const record = await restoredStorage.get(agent.id);
    expect(record?.lastError).toBeUndefined();
    expect(record?.config.model).toBe("fixture/cheap");
    expect(record?.workspaceId).toBe("workspace-pi-owner-proof");
    expect(record?.persistence?.metadata?.runtimeCleanupUnconfirmed).toBe(true);
  } finally {
    await restarted?.flush();
    await manager.flush();
    await storage.flush();
    await rm(cwd, { recursive: true, force: true });
  }
});

function gate() {
  let resolve!: () => void;
  return {
    promise: new Promise<void>((done) => {
      resolve = done;
    }),
    resolve: () => resolve(),
  };
}

test.each(["close", "archive"] as const)(
  "Factory %s persists an ownership hold before waiting for native shutdown",
  async (operation) => {
    const cwd = await mkdtemp(path.join(tmpdir(), "openkals-factory-close-admission-"));
    const logger = createTestLogger(),
      entered = gate(),
      allowed = gate();
    let unsettled = true;
    const clients = createTestAgentClients({
      closeSession: async () => {
        entered.resolve();
        await allowed.promise;
        unsettled = false;
      },
    });
    const create = clients.codex!.createSession.bind(clients.codex!);
    clients.codex!.createSession = async (...args) => {
      const session = await create(...args),
        describe = session.describePersistence.bind(session);
      session.describePersistence = () => {
        const original = describe();
        return (
          original && {
            ...original,
            metadata: {
              ...original.metadata,
              ...(unsettled ? { factoryNativeGoalUnsettled: true } : {}),
              retainedBudget: { used: 12, limit: 20 },
            },
          }
        );
      };
      return session;
    };
    const storagePath = path.join(cwd, "agents"),
      storage = new AgentStorage(storagePath, logger);
    const manager = new AgentManager({ clients, registry: storage, logger });
    let closing: Promise<unknown> | undefined;
    try {
      const agent = await manager.createAgent(
        { provider: "codex", cwd, model: "gpt-6-luna" },
        undefined,
        {
          workspaceId: "workspace-owned-close",
          labels: {
            "openkals.factory.id": "factory-owned-close",
            "openkals.factory.station": "implementation",
            "openkals.factory.generation": "1",
          },
        },
      );
      await manager.flush();
      await storage.flush();
      closing =
        operation === "archive" ? manager.archiveAgent(agent.id) : manager.closeAgent(agent.id);
      await entered.promise;
      const held = await new AgentStorage(storagePath, logger).get(agent.id);
      expect(held).toMatchObject({
        workspaceId: "workspace-owned-close",
        config: { model: "gpt-6-luna" },
        persistence: {
          metadata: {
            runtimeCleanupUnconfirmed: true,
            factoryNativeGoalUnsettled: true,
            retainedBudget: { used: 12, limit: 20 },
          },
        },
      });
      if (operation === "archive") expect(held?.archivedAt).toBeTypeOf("string");
      allowed.resolve();
      await closing;
      await manager.flush();
      await storage.flush();
      const stopped = await new AgentStorage(storagePath, logger).get(agent.id);
      expect(stopped?.persistence?.metadata?.runtimeCleanupUnconfirmed).not.toBe(true);
      expect(stopped?.persistence?.metadata?.factoryNativeGoalUnsettled).not.toBe(true);
      expect(stopped?.persistence?.metadata?.retainedBudget).toEqual({ used: 12, limit: 20 });
    } finally {
      allowed.resolve();
      await closing?.catch(() => undefined);
      await manager.flush();
      await storage.flush();
      await rm(cwd, { recursive: true, force: true });
    }
  },
);

test("a Factory shutdown rejection retains its ownership hold even without a provider cleanup flag", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "openkals-factory-close-rejected-"));
  const logger = createTestLogger();
  const clients = createTestAgentClients({
    closeSession: async () => {
      throw new Error("shutdown acknowledgement missing");
    },
  });
  const storagePath = path.join(cwd, "agents"),
    storage = new AgentStorage(storagePath, logger);
  const manager = new AgentManager({ clients, registry: storage, logger });
  try {
    const agent = await manager.createAgent(
      { provider: "claude", cwd, model: "claude-haiku-4-5" },
      undefined,
      {
        workspaceId: "workspace-owned-rejection",
        labels: { "openkals.factory.id": "factory-owned-rejection" },
      },
    );
    await expect(manager.archiveAgent(agent.id)).rejects.toThrow(
      "shutdown acknowledgement missing",
    );
    await manager.flush();
    await storage.flush();
    const stopped = await new AgentStorage(storagePath, logger).get(agent.id);
    expect(stopped?.persistence?.metadata?.runtimeCleanupUnconfirmed).toBe(true);
    expect(stopped?.archivedAt).toBeTypeOf("string");
    expect(stopped?.config.model).toBe("claude-haiku-4-5");
  } finally {
    await manager.flush();
    await storage.flush();
    await rm(cwd, { recursive: true, force: true });
  }
});

async function retirementFixture(
  options: {
    close?: () => Promise<void>;
    selectModel?: () => Promise<void>;
    factory?: boolean;
    unsettled?: boolean;
  } = {},
) {
  const cwd = await mkdtemp(path.join(tmpdir(), "openkals-runtime-retirement-"));
  const logger = createTestLogger();
  let closes = 0;
  const clients = createTestAgentClients({
    closeSession: async () => {
      closes++;
      await options.close?.();
    },
  });
  const create = clients.codex!.createSession.bind(clients.codex!);
  clients.codex!.createSession = async (...args) => {
    const session = await create(...args),
      describe = session.describePersistence.bind(session);
    if (options.selectModel) session.setModel = options.selectModel;
    session.describePersistence = () => {
      const original = describe();
      return (
        original && {
          ...original,
          metadata: {
            ...original.metadata,
            ...(options.unsettled ? { factoryNativeGoalUnsettled: true } : {}),
            retainedBudget: { used: 12, limit: 20 },
          },
        }
      );
    };
    return session;
  };
  const storagePath = path.join(cwd, "agents"),
    storage = new AgentStorage(storagePath, logger);
  const manager = new AgentManager({ clients, registry: storage, logger });
  const agent = await manager.createAgent(
    { provider: "codex", cwd, model: "gpt-6-luna", modeId: "full-access" },
    undefined,
    {
      workspaceId: "retirement-workspace",
      ...(options.factory ? { labels: { "openkals.factory.id": "retirement-factory" } } : {}),
    },
  );
  await manager.runAgent(agent.id, "Keep the current task and its partial files.", {
    clientMessageId: "factory-request-once",
  });
  await manager.flush();
  await storage.flush();
  return {
    manager,
    agent,
    storage,
    storagePath,
    logger,
    closes: () => closes,
    input: {
      agentId: agent.id,
      expectedMessageId: "factory-request-once",
      expectedProvider: "codex",
      expectedModel: "gpt-6-luna",
    },
    async dispose() {
      if (manager.getAgent(agent.id)) await manager.closeAgent(agent.id).catch(() => undefined);
      await manager.flush();
      await storage.flush();
      await rm(cwd, { recursive: true, force: true });
    },
  };
}

test("conditional retirement waits for native shutdown, then archives with retained goal budget evidence", async () => {
  const entered = gate(),
    allowed = gate();
  const f = await retirementFixture({
    close: async () => {
      entered.resolve();
      await allowed.promise;
    },
  });
  let retiring: Promise<unknown> | undefined;
  try {
    retiring = f.manager.retireAgentRuntime(f.input);
    await entered.promise;
    const held = await new AgentStorage(f.storagePath, f.logger).get(f.agent.id);
    expect(held?.persistence?.metadata?.runtimeCleanupUnconfirmed).toBe(true);
    expect(held?.archivedAt).toBeFalsy();
    const duplicate = await f.manager.retireAgentRuntime(f.input);
    expect(duplicate).toEqual({ kind: "changed" });
    expect(f.closes()).toBe(1);
    allowed.resolve();
    await expect(retiring).resolves.toMatchObject({
      kind: "retired",
      archivedAt: expect.any(String),
    });
    const retired = await new AgentStorage(f.storagePath, f.logger).get(f.agent.id);
    expect(retired?.archivedAt).toBeTypeOf("string");
    expect(retired?.persistence?.metadata?.runtimeCleanupUnconfirmed).not.toBe(true);
    expect(retired?.persistence?.metadata?.retainedBudget).toEqual({ used: 12, limit: 20 });
    expect(retired?.config.model).toBe("gpt-6-luna");
  } finally {
    allowed.resolve();
    await retiring?.catch(() => undefined);
    await f.dispose();
  }
});

test("a newer user prompt wins conditional retirement before shutdown admission", async () => {
  const f = await retirementFixture({ factory: true });
  try {
    const retiring = f.manager.retireAgentRuntime(f.input);
    const newer = f.manager.runAgent(f.agent.id, "Preserve this newer user task.", {
      clientMessageId: "newer-user-request",
    });
    await newer;
    await expect(retiring).resolves.toEqual({ kind: "changed" });
    expect(f.closes()).toBe(0);
    expect(f.manager.getAgent(f.agent.id)?.lifecycle).toBe("idle");
    expect(
      f.manager.getTimeline(f.agent.id).findLast((item) => item.type === "user_message"),
    ).toMatchObject({ clientMessageId: "newer-user-request" });
    expect((await f.storage.get(f.agent.id))?.archivedAt).toBeFalsy();
  } finally {
    await f.dispose();
  }
});

test.each([
  { expectedMessageId: "stale-request" },
  { expectedProvider: "claude" },
  { expectedModel: "another-model" },
])("stale recovery scope cannot retire the current runtime (%j)", async (changed) => {
  const f = await retirementFixture();
  try {
    await expect(f.manager.retireAgentRuntime({ ...f.input, ...changed })).resolves.toEqual({
      kind: "changed",
    });
    expect(f.closes()).toBe(0);
  } finally {
    await f.dispose();
  }
});

test("a model selection awaiting native acknowledgement wins conditional retirement", async () => {
  const selected = gate();
  const f = await retirementFixture({ selectModel: () => selected.promise });
  let selection: Promise<void> | undefined;
  try {
    const retiring = f.manager.retireAgentRuntime(f.input);
    selection = f.manager.setAgentModel(f.agent.id, "another-model");
    await expect(retiring).resolves.toEqual({ kind: "changed" });
    expect(f.closes()).toBe(0);
    selected.resolve();
    await selection;
    expect(f.manager.getAgent(f.agent.id)?.config.model).toBe("another-model");
  } finally {
    selected.resolve();
    await selection;
    await f.dispose();
  }
});

test("a rejected conditional shutdown keeps the durable hold and does not archive as retired", async () => {
  const f = await retirementFixture({
    close: async () => {
      throw new Error("no shutdown acknowledgement");
    },
  });
  try {
    await expect(f.manager.retireAgentRuntime(f.input)).resolves.toEqual({ kind: "unconfirmed" });
    const held = await new AgentStorage(f.storagePath, f.logger).get(f.agent.id);
    expect(held?.persistence?.metadata?.runtimeCleanupUnconfirmed).toBe(true);
    expect(held?.archivedAt).toBeFalsy();
  } finally {
    await f.dispose();
  }
});

test("an unsettled native goal withholds the retirement receipt", async () => {
  const f = await retirementFixture({ unsettled: true });
  try {
    await expect(f.manager.retireAgentRuntime(f.input)).resolves.toEqual({ kind: "unconfirmed" });
    const held = await new AgentStorage(f.storagePath, f.logger).get(f.agent.id);
    expect(held?.persistence?.metadata?.factoryNativeGoalUnsettled).toBe(true);
    expect(held?.archivedAt).toBeFalsy();
  } finally {
    await f.dispose();
  }
});

test("a delegated worker's failed shutdown retains the parent retirement hold", async () => {
  let closed = 0;
  const f = await retirementFixture({
    close: async () => {
      closed++;
      if (closed === 2) throw new Error("delegated shutdown unconfirmed");
    },
  });
  try {
    const child = await f.manager.createAgent(
      { provider: "codex", cwd: f.agent.cwd, model: "gpt-6-luna" },
      undefined,
      { workspaceId: "retirement-workspace", labels: { "openkals.parent-agent-id": f.agent.id } },
    );
    await expect(f.manager.retireAgentRuntime(f.input)).resolves.toEqual({ kind: "unconfirmed" });
    const parent = await new AgentStorage(f.storagePath, f.logger).get(f.agent.id);
    expect(parent?.persistence?.metadata?.runtimeCleanupUnconfirmed).toBe(true);
    expect(parent?.archivedAt).toBeTypeOf("string");
    expect((await f.storage.get(child.id))?.archivedAt).toBeTypeOf("string");
    expect(closed).toBe(2);
  } finally {
    await f.dispose();
  }
});
