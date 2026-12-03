import type { Query, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import * as spawnUtils from "../../utils/spawn.js";
import { ensureAgentLoaded } from "./agent-loading.js";
import { AgentManager } from "./agent-manager.js";
import { startAgentRun } from "./agent-prompt.js";
import { AgentStorage } from "./agent-storage.js";
import { FileAgentTimelineStore } from "./file-agent-timeline-store.js";
import { ClaudeAgentClient } from "./providers/claude/agent.js";

test.each([
  { sessionBeforeInit: false, resume: false },
  { sessionBeforeInit: true, resume: false },
  { sessionBeforeInit: false, resume: true },
])(
  "native-goal runtime diagnostics update before completion (early session: $sessionBeforeInit, resume: $resume)",
  async ({ sessionBeforeInit, resume }) => {
    const cwd = await mkdtemp(path.join(tmpdir(), "openkals-goal-runtime-"));
    const logger = createTestLogger();
    const initialized = Promise.withResolvers<void>();
    const drained = Promise.withResolvers<void>();
    const closed = Promise.withResolvers<void>();
    async function* output() {
      if (sessionBeforeInit) {
        yield {
          type: "command_lifecycle",
          session_id: "native-goal-session",
          command: "goal",
          phase: "start",
        } as unknown as SDKMessage;
        initialized.resolve();
        await Promise.resolve();
      }
      yield {
        type: "system",
        subtype: "init",
        session_id: "native-goal-session",
        model: "claude-haiku-4-5-20251001",
        permissionMode: "bypassPermissions",
      } as SDKMessage;
      yield {
        type: "system",
        subtype: "local_command_output",
        session_id: "native-goal-session",
        content: "Goal set: Create the proof file",
        uuid: "goal-ack",
      } satisfies SDKMessage;
      yield {
        type: "assistant",
        session_id: "native-goal-session",
        parent_tool_use_id: null,
        uuid: "working",
        message: {
          model: "claude-haiku-4-5",
          content: [{ type: "text", text: "Creating the proof file" }],
        },
      } as SDKMessage;
      drained.resolve();
      await closed.promise;
    }
    const query = Object.assign(output(), {
      close: vi.fn(() => closed.resolve()),
      interrupt: vi.fn(async () => undefined),
      supportedModels: vi.fn(async () => []),
      supportedCommands: vi.fn(async () => []),
    }) as unknown as Query;
    const client = new ClaudeAgentClient({
      logger,
      queryFactory: () => query,
      resolveBinary: async () => "/test/claude",
    });
    const manager = new AgentManager({ clients: { claude: client }, logger });
    vi.spyOn(client, "isAvailable").mockResolvedValue(true);
    let agentId: string | undefined;
    try {
      const config = {
        provider: "claude",
        cwd,
        model: "claude-haiku-4-5",
        modeId: "bypassPermissions",
      };
      const agent = resume
        ? await manager.resumeAgentFromPersistence(
            { provider: "claude", sessionId: "native-goal-session" },
            config,
          )
        : await manager.createAgent(config, undefined, { workspaceId: undefined });
      agentId = agent.id;
      const goal = startAgentRun(manager, agent.id, "/goal Create the proof file", logger);
      if (sessionBeforeInit) await initialized.promise;
      await goal;
      await drained.promise;
      await vi.waitFor(() => {
        expect(manager.getAgent(agent.id)?.runtimeInfo).toMatchObject({
          sessionId: "native-goal-session",
          model: "claude-haiku-4-5",
          modeId: "bypassPermissions",
          extra: { runtimeModel: "claude-haiku-4-5-20251001" },
        });
      });
      expect(manager.getAgent(agent.id)?.lifecycle).toBe("running");
      expect(manager.getAgent(agent.id)?.config.model).toBe("claude-haiku-4-5");
    } finally {
      if (agentId) await manager.closeAgent(agentId);
      await manager.flush();
      await rm(cwd, { recursive: true, force: true });
    }
  },
);

test("an idle tool-owner crash persists its cleanup fence through manager and storage restart", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "openkals-goal-restart-"));
  const logger = createTestLogger();
  const drained = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const child = new EventEmitter() as ChildProcess;
  child.stderr = new EventEmitter() as ChildProcess["stderr"];
  const spawn = vi.spyOn(spawnUtils, "spawnProcess").mockReturnValue(child);
  async function* output() {
    yield {
      type: "system",
      subtype: "init",
      session_id: "retained-tool-owner",
      model: "claude-haiku-4-5",
      permissionMode: "default",
      mcp_servers: [{ name: "external", status: "connected" }],
    } as SDKMessage;
    yield {
      type: "system",
      subtype: "local_command_output",
      session_id: "retained-tool-owner",
      content: "Goal set: Create the proof file",
      uuid: "goal-ack",
    } satisfies SDKMessage;
    yield {
      type: "assistant",
      session_id: "retained-tool-owner",
      parent_tool_use_id: null,
      message: { content: [{ type: "text", text: "Created the proof file" }] },
    } as SDKMessage;
    yield {
      type: "result",
      subtype: "success",
      session_id: "retained-tool-owner",
      result: "Created the proof file",
      usage: { input_tokens: 1, output_tokens: 1 },
      total_cost_usd: 0,
    } as SDKMessage;
    drained.resolve();
    await closed.promise;
  }
  const query = Object.assign(output(), {
    close: vi.fn(() => closed.resolve()),
    interrupt: vi.fn(async () => undefined),
    supportedModels: vi.fn(async () => []),
    supportedCommands: vi.fn(async () => []),
  }) as unknown as Query;
  const client = new ClaudeAgentClient({
    logger,
    queryFactory: ({ options }) => {
      options.spawnClaudeCodeProcess?.({
        command: "node",
        args: ["claude.js"],
        cwd,
        env: {},
        signal: new AbortController().signal,
      });
      return query;
    },
    resolveBinary: async () => "/test/claude",
  });
  const storagePath = path.join(cwd, "agents");
  const timelinePath = path.join(cwd, "timelines");
  const storage = new AgentStorage(storagePath, logger);
  const manager = new AgentManager({
    clients: { claude: client },
    logger,
    registry: storage,
    durableTimelineStore: new FileAgentTimelineStore(timelinePath),
  });
  let agentId: string | undefined;
  let restarted: AgentManager | undefined;
  try {
    const agent = await manager.createAgent(
      { provider: "claude", cwd, model: "claude-haiku-4-5" },
      undefined,
      { workspaceId: undefined, labels: { "factory.station": "implementation" } },
    );
    agentId = agent.id;
    await startAgentRun(manager, agent.id, "/goal Create the proof file", logger, {
      runOptions: { clientMessageId: "goal-before-restart" },
    });
    await drained.promise;
    await vi.waitFor(() => expect(manager.getAgent(agent.id)?.lifecycle).toBe("idle"));
    child.emit("exit", null, "SIGKILL");
    await vi.waitFor(() => {
      expect(manager.getAgent(agent.id)?.lifecycle).toBe("error");
      expect(manager.getAgent(agent.id)?.lastError).toContain(
        "Claude tool cleanup is unconfirmed.",
      );
    });
    await manager.flush();
    await storage.flush();
    const disk = new AgentStorage(storagePath, logger);
    expect((await disk.get(agent.id))?.persistence?.metadata?.runtimeCleanupUnconfirmed).toBe(true);
    await manager.closeAgent(agent.id);
    await manager.flush();
    await storage.flush();
    const restoredStorage = new AgentStorage(storagePath, logger);
    const restoredQuery = vi.fn(() => query);
    const restoredClient = new ClaudeAgentClient({ logger, queryFactory: restoredQuery });
    vi.spyOn(restoredClient, "isAvailable").mockResolvedValue(true);
    restarted = new AgentManager({
      clients: { claude: restoredClient },
      logger,
      registry: restoredStorage,
      durableTimelineStore: new FileAgentTimelineStore(timelinePath),
    });
    const restored = await ensureAgentLoaded(agent.id, {
      agentManager: restarted,
      agentStorage: restoredStorage,
      logger,
    });
    expect(restored.id).toBe(agent.id);
    expect(restored.config.model).toBe("claude-haiku-4-5");
    expect(restored.labels).toEqual({ "factory.station": "implementation" });
    expect(restored.persistence?.sessionId).toBe("retained-tool-owner");
    expect(restarted.getTimeline(agent.id)).toContainEqual(
      expect.objectContaining({
        type: "user_message",
        text: "/goal Create the proof file",
      }),
    );
    await expect(restarted.runAgent(agent.id, "Continue")).rejects.toThrow(
      "Claude tool cleanup is unconfirmed.",
    );
    expect(restoredQuery).not.toHaveBeenCalled();
  } finally {
    if (agentId) {
      if (restarted?.getAgent(agentId)) await restarted.closeAgent(agentId);
      if (manager.getAgent(agentId)) await manager.closeAgent(agentId);
    }
    await restarted?.flush();
    await manager.flush();
    spawn.mockRestore();
    vi.restoreAllMocks();
    await rm(cwd, { recursive: true, force: true });
  }
});
