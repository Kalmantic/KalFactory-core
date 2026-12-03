import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PARENT_AGENT_ID_LABEL } from "@openkals/protocol/agent-labels";
import { expect, test } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import { AgentManager, type AgentSessionHandoffInput } from "./agent-manager.js";
import { ensureAgentLoaded } from "./agent-loading.js";
import { cancelAgentRunCommand, archiveAgentCommand } from "./lifecycle-command.js";
import { AgentStorage } from "./agent-storage.js";
import { FileAgentTimelineStore } from "./file-agent-timeline-store.js";
import { FileQuotaRecoveryStore, QuotaRecovery, type QuotaRecoveryWork } from "./quota-recovery.js";

function gate() {
  let release: () => void = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

test("owner admission sees acknowledged source cleanup rather than the temporary shutdown hold", async () => {
  const f = await handoffFixture();
  let cleanupAtAdmission: unknown;
  try {
    f.input.admit = async () => {
      cleanupAtAdmission =
        f.manager.getAgent(f.source.id)?.persistence?.metadata?.runtimeCleanupUnconfirmed ?? false;
      return { requestId: "acknowledged-owner-admission" };
    };
    expect(await f.manager.handoffAgentSession(f.input)).toEqual({
      kind: "started",
      agentId: f.source.id,
    });
    expect(cleanupAtAdmission).toBe(false);
  } finally {
    await f.cleanup();
  }
});

test("quota handoff stops delegated daemon workers before creating the replacement", async () => {
  const f = await handoffFixture();
  let childStopped = false;
  try {
    const child = await f.manager.createAgent(
      { provider: "claude", cwd: f.root, model: "claude-haiku-4-5" },
      undefined,
      { workspaceId: "same-workspace", labels: { [PARENT_AGENT_ID_LABEL]: f.source.id } },
    );
    if (!child.session) throw new Error("Missing child session");
    const close = child.session.close.bind(child.session);
    child.session.close = async () => {
      await close();
      childStopped = true;
    };
    const create = f.clients.codex!.createSession.bind(f.clients.codex!);
    f.clients.codex!.createSession = async (...args) => {
      expect(childStopped).toBe(true);
      return create(...args);
    };
    expect(await f.manager.handoffAgentSession(f.input)).toEqual({
      kind: "started",
      agentId: f.source.id,
    });
    expect((await f.storage.get(child.id))?.archivedAt).toEqual(expect.any(String));
  } finally {
    await f.cleanup();
  }
});

test("unconfirmed delegated shutdown survives storage restart and blocks a replacement", async () => {
  const f = await handoffFixture();
  try {
    const child = await f.manager.createAgent(
      { provider: "claude", cwd: f.root, model: "claude-haiku-4-5" },
      undefined,
      { workspaceId: "same-workspace", labels: { [PARENT_AGENT_ID_LABEL]: f.source.id } },
    );
    if (!child.session) throw new Error("Missing child session");
    const close = child.session.close.bind(child.session);
    child.session.close = async () => {
      await close();
      throw new Error("Child shutdown ACK lost");
    };
    expect(await f.manager.handoffAgentSession(f.input)).toEqual({ kind: "unconfirmed" });
    expect(f.counts()).toEqual({ creations: 0, admissions: 0 });
    const storage = new AgentStorage(path.join(f.root, "agents"), f.logger);
    expect(
      (await storage.get(f.source.id))?.persistence?.metadata?.runtimeSessionHandoffUnconfirmed,
    ).toBe(true);
    await expect(
      ensureAgentLoaded(f.source.id, {
        agentManager: f.manager,
        agentStorage: storage,
        logger: f.logger,
      }),
    ).rejects.toThrow(/unconfirmed|reconciliation/i);
  } finally {
    await f.cleanup();
  }
});

test("Stop during delegated shutdown prevents replacement after the child acknowledges", async () => {
  const f = await handoffFixture();
  const entered = gate(),
    stopped = gate();
  let recovery: Promise<unknown> | undefined;
  try {
    const child = await f.manager.createAgent(
      { provider: "claude", cwd: f.root, model: "claude-haiku-4-5" },
      undefined,
      { workspaceId: "same-workspace", labels: { [PARENT_AGENT_ID_LABEL]: f.source.id } },
    );
    if (!child.session) throw new Error("Missing child session");
    const close = child.session.close.bind(child.session);
    child.session.close = async () => {
      entered.release();
      await stopped.promise;
      await close();
    };
    recovery = f.manager.handoffAgentSession(f.input);
    await entered.promise;
    const coldStorage = new AgentStorage(path.join(f.root, "agents"), f.logger);
    expect(
      (await coldStorage.get(f.source.id))?.persistence?.metadata?.runtimeSessionHandoffUnconfirmed,
    ).toBe(true);
    f.abort.abort();
    stopped.release();
    expect(await recovery).toEqual({ kind: "changed" });
    expect(f.counts()).toEqual({ creations: 0, admissions: 0 });
    expect((await f.storage.get(child.id))?.archivedAt).toEqual(expect.any(String));
  } finally {
    stopped.release();
    await recovery;
    await f.cleanup();
  }
});

async function handoffFixture(openkalsTools: "all" | "none" = "all") {
  const root = await mkdtemp(path.join(tmpdir(), "openfactory-handoff-race-"));
  const logger = createTestLogger();
  const clients = createTestAgentClients();
  const sourceCreate = clients.claude!.createSession.bind(clients.claude!);
  let sourceLaunch: Parameters<typeof sourceCreate>[0] | undefined;
  clients.claude!.createSession = (...args) => {
    sourceLaunch = args[0];
    return sourceCreate(...args);
  };
  const storage = new AgentStorage(path.join(root, "agents"), logger);
  const manager = new AgentManager({
    clients,
    registry: storage,
    durableTimelineStore: new FileAgentTimelineStore(path.join(root, "timelines")),
    mcpBaseUrl: "http://127.0.0.1:49123/mcp",
    logger,
  });
  const source = await manager.createAgent(
    { provider: "claude", cwd: root, model: "claude-haiku-4-5", modeId: "bypassPermissions" },
    undefined,
    { workspaceId: "same-workspace", openkalsTools },
  );
  const session = source.session;
  if (!session) throw new Error("Missing source session");
  let creations = 0;
  let admissions = 0;
  const create = clients.codex!.createSession.bind(clients.codex!);
  clients.codex!.createSession = async (...args) => {
    creations++;
    return create(...args);
  };
  const abort = new AbortController();
  const input: AgentSessionHandoffInput = {
    agentId: source.id,
    expectedSession: session,
    expectedUpdatedAt: source.updatedAt.getTime(),
    target: { provider: "codex", model: "gpt-6-luna", modeId: "full-access" },
    context: "Continue the approved task and retain its existing work.",
    openkalsTools,
    signal: abort.signal,
    admit: async () => {
      admissions++;
      return { requestId: "durable-admission" };
    },
  };
  return {
    root,
    logger,
    clients,
    storage,
    manager,
    source,
    sourceLaunch,
    session,
    input,
    abort,
    counts: () => ({ creations, admissions }),
    cleanup: async () => {
      for (const agent of manager.listAgents()) await manager.closeAgent(agent.id);
      await manager.flush();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test("quota recovery transfers a chat from Claude to Codex after durable admission, retaining history", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "openfactory-quota-handoff-"));
  const logger = createTestLogger();
  const clients = createTestAgentClients();
  const storage = new AgentStorage(path.join(root, "agents"), logger);
  const timelinePath = path.join(root, "timelines");
  const manager = new AgentManager({
    clients,
    registry: storage,
    durableTimelineStore: new FileAgentTimelineStore(timelinePath),
    logger,
  });
  const store = new FileQuotaRecoveryStore(path.join(root, "recovery"));
  const events: string[] = [];
  try {
    const created = await manager.createAgent(
      {
        provider: "claude",
        cwd: root,
        model: "claude-haiku-4-5",
        modeId: "bypassPermissions",
        systemPrompt: "Preserve the approved role and checklist.",
      },
      undefined,
      {
        workspaceId: "original-workspace",
        initialTitle: "Boris",
        labels: { purpose: "original-chat" },
      },
    );
    await manager.runAgent(created.id, "Original approved brief", {
      clientMessageId: "original-task",
    });
    const source = manager.getAgent(created.id);
    if (!source?.session) throw new Error("Missing source runtime");
    const sourceSession = source.session;
    const close = sourceSession.close.bind(sourceSession);
    sourceSession.close = async () => {
      await close();
      events.push("claude-stopped");
    };
    const create = clients.codex!.createSession.bind(clients.codex!);
    clients.codex!.createSession = async (...args) => {
      expect(events).toEqual(["claude-stopped"]);
      expect((await store.get(`agent:${source.id}`))?.phase).toBe("continuing");
      events.push("codex-create");
      return create(...args);
    };
    const work: QuotaRecoveryWork = {
      scopeKey: `agent:${source.id}`,
      agentId: source.id,
      cwd: root,
      revision: String(source.updatedAt.getTime()),
      taskId: "approved-task",
      failureId: "provider-quota-failure",
      current: { provider: "claude", model: "claude-haiku-4-5" },
      failure: { code: "usageLimitExceeded", error: "Usage limit reached" },
    };
    const healer = new QuotaRecovery(store, {
      inspect: async () => work,
      providers: async () => [
        {
          provider: "codex",
          enabled: true,
          status: "ready",
          authStatus: "authenticated",
          models: [{ provider: "codex", id: "gpt-6-luna", label: "Luna" }],
        },
      ],
      replace: (input) =>
        manager.handoffAgentSession({
          agentId: source.id,
          expectedSession: sourceSession,
          expectedUpdatedAt: source.updatedAt.getTime(),
          target: { ...input.binding, modeId: "full-access" },
          context:
            "Original approved brief. Preserve the existing files and verify work before retrying tools.",
          openkalsTools: "all",
          signal: input.signal,
          admit: input.admit,
        }),
    });
    expect(await healer.recover(work.scopeKey, work.failureId)).toEqual({
      kind: "healed",
      agentId: source.id,
      binding: { provider: "codex", model: "gpt-6-luna" },
    });
    expect(manager.getAgent(source.id)).toMatchObject({
      id: source.id,
      provider: "codex",
      workspaceId: "original-workspace",
      createdAt: source.createdAt,
      labels: { purpose: "original-chat" },
      config: {
        cwd: root,
        model: "gpt-6-luna",
        systemPrompt: "Preserve the approved role and checklist.",
      },
    });
    await manager.waitForAgentEvent(source.id, { signal: AbortSignal.timeout(2000) });
    await manager.closeAgent(source.id);
    await manager.flush();
    const record = await new AgentStorage(path.join(root, "agents"), logger).get(source.id);
    expect(record).toMatchObject({
      provider: "codex",
      title: "Boris",
      workspaceId: "original-workspace",
      persistence: { provider: "codex" },
    });
    const history = await new FileAgentTimelineStore(timelinePath).getCommittedSnapshot(source.id);
    expect(history.historyComplete).toBe(true);
    expect(
      history.rows.some(
        (row) => row.item.type === "user_message" && row.item.text === "Original approved brief",
      ),
    ).toBe(true);
    expect(
      history.rows.some(
        (row) =>
          row.item.type === "user_message" &&
          row.item.author?.kind === "system" &&
          row.item.text.includes("Original approved brief"),
      ),
    ).toBe(true);
  } finally {
    for (const agent of manager.listAgents()) await manager.closeAgent(agent.id);
    await manager.flush();
    await rm(root, { recursive: true, force: true });
  }
});

test("Stop remains actionable while the source closes and prevents replacement", async () => {
  const f = await handoffFixture();
  const entered = gate(),
    stopped = gate();
  const close = f.session.close.bind(f.session);
  f.session.close = async () => {
    entered.release();
    await stopped.promise;
    await close();
  };
  try {
    const recovery = f.manager.handoffAgentSession(f.input);
    await entered.promise;
    const cancel = cancelAgentRunCommand(
      { agentManager: f.manager, logger: f.logger },
      f.source.id,
    );
    stopped.release();
    expect(await recovery).toEqual({ kind: "changed" });
    expect((await cancel).cancelled).toBe(true);
    expect(f.counts()).toEqual({ creations: 0, admissions: 0 });
  } finally {
    stopped.release();
    await f.cleanup();
  }
});

test("Stop during native creation closes the replacement without sending a prompt", async () => {
  const f = await handoffFixture();
  const entered = gate(),
    created = gate();
  const create = f.clients.codex!.createSession.bind(f.clients.codex!);
  let prompts = 0;
  let closes = 0;
  f.clients.codex!.createSession = async (...args) => {
    const session = await create(...args);
    const start = session.startTurn.bind(session),
      close = session.close.bind(session);
    session.startTurn = async (...turn) => {
      prompts++;
      return start(...turn);
    };
    session.close = async () => {
      closes++;
      await close();
    };
    entered.release();
    await created.promise;
    return session;
  };
  try {
    const recovery = f.manager.handoffAgentSession(f.input);
    await entered.promise;
    const cancel = cancelAgentRunCommand(
      { agentManager: f.manager, logger: f.logger },
      f.source.id,
    );
    created.release();
    expect(await recovery).toEqual({ kind: "changed" });
    expect((await cancel).cancelled).toBe(true);
    expect({ prompts, closes }).toEqual({ prompts: 0, closes: 1 });
    const reopened = await ensureAgentLoaded(f.source.id, {
      agentManager: f.manager,
      agentStorage: f.storage,
      logger: f.logger,
    });
    expect(reopened).toMatchObject({
      id: f.source.id,
      provider: "claude",
      config: { model: "claude-haiku-4-5" },
    });
  } finally {
    created.release();
    await f.cleanup();
  }
});

test("unconfirmed source cleanup withholds admission and survives reload", async () => {
  const f = await handoffFixture();
  f.session.close = async () => {
    throw new Error("Source worker stop is unconfirmed");
  };
  try {
    expect(await f.manager.handoffAgentSession(f.input)).toEqual({ kind: "unconfirmed" });
    expect(f.counts()).toEqual({ creations: 0, admissions: 0 });
    await expect(
      ensureAgentLoaded(f.source.id, {
        agentManager: f.manager,
        agentStorage: f.storage,
        logger: f.logger,
      }),
    ).rejects.toThrow("Runtime cleanup is unconfirmed");
    const storage = new AgentStorage(path.join(f.root, "agents"), f.logger);
    const restarted = new AgentManager({ clients: f.clients, registry: storage, logger: f.logger });
    await expect(
      ensureAgentLoaded(f.source.id, {
        agentManager: restarted,
        agentStorage: storage,
        logger: f.logger,
      }),
    ).rejects.toThrow("Runtime cleanup is unconfirmed");
    await restarted.flush();
  } finally {
    await f.cleanup();
  }
});

test("lost native creation acknowledgement cannot resurrect the old provider", async () => {
  const f = await handoffFixture();
  f.clients.codex!.createSession = async () => {
    throw new Error("Native creation acknowledgement lost");
  };
  try {
    expect(await f.manager.handoffAgentSession(f.input)).toEqual({ kind: "unconfirmed" });
    expect(f.counts().admissions).toBe(1);
    const record = await f.storage.get(f.source.id);
    expect(record?.persistence?.metadata?.runtimeCleanupUnconfirmed).toBe(true);
    await expect(
      ensureAgentLoaded(f.source.id, {
        agentManager: f.manager,
        agentStorage: f.storage,
        logger: f.logger,
      }),
    ).rejects.toThrow("Runtime cleanup is unconfirmed");
  } finally {
    await f.cleanup();
  }
});

test("authorized handoff context is available before a native goal can schedule work", async () => {
  const f = await handoffFixture();
  const role = f.source.config.systemPrompt;
  f.input.context =
    'Authored instructions: [{"author":{"kind":"user","label":"Owner"},"text":"Finish the report. Do not publish or deploy."}]';
  f.input.recoveryGoal = () => ({
    id: "goal",
    revision: "1",
    objective: "Finish the report",
    tokenBudget: null,
    tokensUsed: 0,
    timeUsedSeconds: 0,
    nativeTokenBudget: null,
  });
  const create = f.clients.codex!.createSession.bind(f.clients.codex!);
  let goalActivationContext: string | undefined;
  f.clients.codex!.createSession = async (...args) => {
    const session = await create(...args);
    session.restoreRecoveryGoal = async (_input, admission) => {
      await admission();
      goalActivationContext = args[0].systemPrompt;
    };
    return session;
  };
  try {
    expect(await f.manager.handoffAgentSession(f.input)).toMatchObject({ kind: "started" });
    expect(goalActivationContext).toContain(f.input.context);
    expect(f.manager.getAgent(f.source.id)?.config.systemPrompt).toBe(role);
  } finally {
    await f.cleanup();
  }
});

test.each(["goal setup", "task startup"])(
  "lost %s acknowledgement stays fenced after physical cleanup and cold restart",
  async (phase) => {
    const f = await handoffFixture();
    const create = f.clients.codex!.createSession.bind(f.clients.codex!);
    f.clients.codex!.createSession = async (...args) => {
      const session = await create(...args);
      if (phase === "goal setup")
        session.restoreRecoveryGoal = async () => {
          throw new Error("Native goal acknowledgement lost");
        };
      else
        session.startTurn = async () => {
          throw new Error("Native task acknowledgement lost");
        };
      return session;
    };
    if (phase === "goal setup")
      f.input.recoveryGoal = () => ({
        id: "goal",
        revision: "1",
        objective: "Finish",
        tokenBudget: null,
        tokensUsed: 0,
        timeUsedSeconds: 0,
        nativeTokenBudget: null,
      });
    try {
      const result = await f.manager.handoffAgentSession(f.input);
      expect(result.kind).not.toBe("started");
      expect(f.counts()).toEqual({ creations: 1, admissions: 1 });
      const storage = new AgentStorage(path.join(f.root, "agents"), f.logger);
      expect(
        (await storage.get(f.source.id))?.persistence?.metadata?.runtimeSessionHandoffUnconfirmed,
      ).toBe(true);
      const restarted = new AgentManager({
        clients: f.clients,
        registry: storage,
        logger: f.logger,
      });
      await expect(
        ensureAgentLoaded(f.source.id, {
          agentManager: restarted,
          agentStorage: storage,
          logger: f.logger,
        }),
      ).rejects.toThrow(/unconfirmed/i);
      await restarted.flush();
      expect(f.counts().creations).toBe(1);
    } finally {
      await f.cleanup();
    }
  },
);

test("failed durable admission never creates a native replacement or leaves a false creation fence", async () => {
  const f = await handoffFixture();
  f.input.admit = async () => {
    throw new Error("Admission could not be written");
  };
  try {
    expect(await f.manager.handoffAgentSession(f.input)).toEqual({ kind: "changed" });
    expect(f.counts().creations).toBe(0);
    expect(
      (await f.storage.get(f.source.id))?.persistence?.metadata?.runtimeSessionHandoffUnconfirmed,
    ).not.toBe(true);
    const restored = await ensureAgentLoaded(f.source.id, {
      agentManager: f.manager,
      agentStorage: f.storage,
      logger: f.logger,
    });
    expect(restored.provider).toBe("claude");
  } finally {
    await f.cleanup();
  }
});

test("archive during source cleanup preserves the archive and never starts a replacement", async () => {
  const f = await handoffFixture();
  const entered = gate(),
    stopped = gate();
  const close = f.session.close.bind(f.session);
  f.session.close = async () => {
    entered.release();
    await stopped.promise;
    await close();
  };
  try {
    const recovery = f.manager.handoffAgentSession(f.input);
    await entered.promise;
    const archived = archiveAgentCommand(
      { agentManager: f.manager, agentStorage: f.storage, logger: f.logger },
      f.source.id,
    );
    stopped.release();
    expect(await recovery).toEqual({ kind: "changed" });
    expect((await archived).record.archivedAt).toEqual(expect.any(String));
    expect(f.counts()).toEqual({ creations: 0, admissions: 0 });
  } finally {
    stopped.release();
    await f.cleanup();
  }
});

test.each(["openkals.factory.id", "openkals.coworker.run-id"])(
  "%s keeps model handoff with its run owner",
  async (label) => {
    const f = await handoffFixture();
    try {
      await f.manager.setLabels(f.source.id, { [label]: "owning-run" });
      const source = f.manager.getAgent(f.source.id);
      if (!source) throw new Error("Source disappeared");
      f.input.expectedUpdatedAt = source.updatedAt.getTime();
      expect(() => f.manager.handoffAgentSession(f.input)).toThrow("The owning run must authorize");
      expect(f.counts()).toEqual({ creations: 0, admissions: 0 });
    } finally {
      await f.cleanup();
    }
  },
);

test("a newer selected model invalidates the old failure before any runtime closes", async () => {
  const f = await handoffFixture();
  try {
    await f.manager.setAgentModel(f.source.id, "claude-haiku-4-5-20251001");
    expect(await f.manager.handoffAgentSession(f.input)).toEqual({ kind: "changed" });
    expect(f.manager.getAgent(f.source.id)?.config.model).toBe("claude-haiku-4-5-20251001");
    expect(f.counts()).toEqual({ creations: 0, admissions: 0 });
  } finally {
    await f.cleanup();
  }
});

test("an owner with no internal tools does not gain the daemon MCP server on handoff", async () => {
  const f = await handoffFixture("none");
  f.manager.setMcpBaseUrl("http://127.0.0.1:49123/mcp");
  const create = f.clients.codex!.createSession.bind(f.clients.codex!);
  let mcpServers: unknown;
  let toolCatalog: unknown;
  const resume = f.clients.codex!.resumeSession.bind(f.clients.codex!);
  const resumed: unknown[] = [];
  f.clients.codex!.resumeSession = (...args) => {
    resumed.push({
      mcpServers: args[1]?.mcpServers,
      toolCatalog: args[2]?.openkalsTools,
      grant: args[1]?.openkalsTools,
    });
    return resume(...args);
  };
  f.clients.codex!.createSession = async (...args) => {
    mcpServers = args[0].mcpServers;
    toolCatalog = args[1]?.openkalsTools;
    return create(...args);
  };
  try {
    expect(f.sourceLaunch).toMatchObject({ openkalsTools: "none" });
    expect(f.sourceLaunch?.mcpServers).toBeUndefined();
    expect(await f.manager.handoffAgentSession(f.input)).toEqual({
      kind: "started",
      agentId: f.source.id,
    });
    expect(mcpServers).toBeUndefined();
    expect(toolCatalog).toBeUndefined();
    await f.manager.waitForAgentEvent(f.source.id, { signal: AbortSignal.timeout(2000) });
    await f.manager.reloadAgentSession(f.source.id);
    await f.manager.closeAgent(f.source.id);
    const storage = new AgentStorage(path.join(f.root, "agents"), f.logger);
    const restarted = new AgentManager({
      clients: f.clients,
      registry: storage,
      durableTimelineStore: new FileAgentTimelineStore(path.join(f.root, "timelines")),
      mcpBaseUrl: "http://127.0.0.1:49123/mcp",
      logger: f.logger,
    });
    try {
      const restored = await ensureAgentLoaded(f.source.id, {
        agentManager: restarted,
        agentStorage: storage,
        logger: f.logger,
      });
      expect(restored.config.openkalsTools).toBe("none");
      expect(resumed).toEqual([
        { mcpServers: undefined, toolCatalog: undefined, grant: "none" },
        { mcpServers: undefined, toolCatalog: undefined, grant: "none" },
      ]);
    } finally {
      if (restarted.getAgent(f.source.id)) await restarted.closeAgent(f.source.id);
      await restarted.flush();
    }
  } finally {
    await f.cleanup();
  }
});

test("a handoff cannot expand a recorded no-tools grant", async () => {
  const f = await handoffFixture("none");
  try {
    f.input.openkalsTools = "all";
    expect(() => f.manager.handoffAgentSession(f.input)).toThrow(
      "cannot expand the source's internal-tool grant",
    );
    expect(f.counts()).toEqual({ creations: 0, admissions: 0 });
  } finally {
    await f.cleanup();
  }
});
