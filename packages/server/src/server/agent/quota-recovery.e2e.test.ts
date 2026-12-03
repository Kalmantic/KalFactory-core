import path from "node:path";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { AGENT_RECOVERY_OWNER_RPC, type AgentRecoveryOwnerRequest } from "@openkals/plugin/server";
import { expect, test } from "vitest";
import { BUILTIN_PROVIDER_IDS } from "@openkals/protocol/provider-manifest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { withTimeout } from "../../utils/promise-timeout.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import { createTestopenKalsDaemon } from "../test-utils/openkals-daemon.js";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { startAgentRun } from "./agent-prompt.js";
import { FileQuotaRecoveryStore } from "./quota-recovery.js";
import { FileAgentTimelineStore } from "./file-agent-timeline-store.js";

test("public follow-up sends deliver each output schema to the provider and retain it on disk", async () => {
  const clients = createTestAgentClients();
  clients.codex!.capabilities.supportsOutputSchema = true;
  const received: unknown[] = [];
  const create = clients.codex!.createSession.bind(clients.codex!);
  clients.codex!.createSession = async (...args) => {
    const session = await create(...args);
    session.capabilities.supportsOutputSchema = true;
    const start = session.startTurn.bind(session);
    session.startTurn = async (...turn) => {
      received.push(turn[1]?.outputSchema);
      return start(...turn);
    };
    return session;
  };
  const host = await createTestopenKalsDaemon({ agentClients: clients, pluginsEnabled: false });
  const client = new DaemonClient({ url: `ws://127.0.0.1:${host.port}/ws`, appVersion: "2.6.27" });
  const first = { type: "object", properties: { verdict: { type: "string" } } };
  const correction = { type: "object", properties: { corrected: { type: "boolean" } } };
  try {
    expect(host.port).not.toBe(6767);
    await client.connect();
    const source = await host.daemon.agentManager.createAgent(
      { provider: "codex", cwd: host.openkalsHome, model: "gpt-6-luna" },
      undefined,
      { openkalsTools: "none" },
    );
    await client.sendAgentMessage(source.id, "Review the capture", {
      messageId: "first-work",
      outputSchema: first,
    });
    await client.waitForFinish(source.id, 5_000);
    await client.sendAgentMessage(source.id, "Correct the request", {
      messageId: "correction-work",
      outputSchema: correction,
    });
    await client.waitForFinish(source.id, 5_000);
    await client.sendAgentMessage(source.id, "A later unstructured task", {
      messageId: "later-work",
    });
    await client.waitForFinish(source.id, 5_000);
    expect(received).toEqual([first, correction, undefined]);
    await host.daemon.agentManager.getTimelineRows(source.id);
    const cold = new FileAgentTimelineStore(path.join(host.openkalsHome, "agent-timelines"));
    const rows = await cold.getCommittedRows(source.id);
    expect(
      rows
        .filter(({ item }) => item.type === "user_message")
        .map(({ item }) => (item.type === "user_message" ? item.outputSchema : null)),
    ).toEqual([first, correction, undefined]);
  } finally {
    await client.close();
    await host.close();
  }
});

test("an unsupported schema send cannot interrupt an existing active turn", async () => {
  const clients = createTestAgentClients({ holdTurnAfterStart: () => true });
  const host = await createTestopenKalsDaemon({ agentClients: clients, pluginsEnabled: false });
  const client = new DaemonClient({ url: `ws://127.0.0.1:${host.port}/ws`, appVersion: "2.6.27" });
  try {
    await client.connect();
    const manager = host.daemon.agentManager;
    const agent = await manager.createAgent(
      { provider: "claude", cwd: host.openkalsHome, model: "claude-haiku-4-5" },
      undefined,
      { openkalsTools: "none" },
    );
    await client.sendAgentMessage(agent.id, "Retain this active task", {
      messageId: "active-work",
    });
    const turnId = manager.getAgent(agent.id)?.activeForegroundTurnId;
    expect(turnId).toEqual(expect.any(String));
    await expect(
      client.sendAgentMessage(agent.id, "Require unsupported native output", {
        messageId: "unsupported-work",
        outputSchema: { type: "object" },
      }),
    ).rejects.toThrow(/cannot enforce a native output schema/);
    expect(manager.getAgent(agent.id)).toMatchObject({
      lifecycle: "running",
      activeForegroundTurnId: turnId,
    });
    expect(
      manager
        .getTimeline(agent.id)
        .filter((item) => item.type === "user_message")
        .map((item) => (item.type === "user_message" ? item.clientMessageId : null)),
    ).toEqual(["active-work"]);
  } finally {
    await client.close();
    await host.close();
  }
});

test("the bootstrapped daemon heals an unseen chat and a later viewer receives the retained identity", async () => {
  const clients = createTestAgentClients({ supportsMcpServers: true });
  const sourceCreate = clients.codex!.createSession.bind(clients.codex!);
  clients.codex!.createSession = async (...args) => {
    const session = await sourceCreate(...args);
    session.startTurn = async () => {
      throw new Error("Usage limit reached");
    };
    return session;
  };
  const catalog = clients.claude!.fetchCatalog.bind(clients.claude!);
  clients.claude!.fetchCatalog = async (...args) => ({
    ...(await catalog(...args)),
    authStatus: "authenticated",
  });
  const host = await createTestopenKalsDaemon({
    agentClients: clients,
    pluginsEnabled: false,
    providerOverrides: Object.fromEntries(
      BUILTIN_PROVIDER_IDS.map((id) => [id, { enabled: ["codex", "claude"].includes(id) }]),
    ),
  });
  const manager = host.daemon.agentManager;
  const client = new DaemonClient({ url: `ws://127.0.0.1:${host.port}/ws`, appVersion: "2.6.24" });
  const setup = new DaemonClient({ url: `ws://127.0.0.1:${host.port}/ws`, appVersion: "2.6.24" });
  let unsubscribe = () => {};
  try {
    expect(host.port).not.toBe(6767);
    await setup.connect();
    await setup.fetchAgents();
    const created = await setup.createWorkspace({
      source: { kind: "directory", path: host.openkalsHome },
    });
    if (!created.workspace) throw new Error(created.error ?? "Workspace creation failed");
    const workspaceId = created.workspace.id;
    await setup.close();
    const source = await manager.createAgent(
      {
        provider: "codex",
        cwd: host.openkalsHome,
        model: "gpt-6-luna",
        modeId: "full-access",
        systemPrompt: "Retain the approved role.",
      },
      undefined,
      { workspaceId, openkalsTools: "none" },
    );
    const healed = new Promise<void>((resolve) => {
      unsubscribe = manager.subscribe(
        (event) => {
          if (
            event.type === "agent_stream" &&
            event.agentId === source.id &&
            event.event.type === "timeline" &&
            event.event.item.type === "assistant_message" &&
            event.event.item.text.startsWith("[Healer] Continuing with claude")
          )
            resolve();
        },
        { replayState: false },
      );
    });
    await startAgentRun(
      manager,
      source.id,
      "Finish the original task without publishing.",
      createTestLogger(),
      { runOptions: { clientMessageId: "original-request" } },
    );
    await withTimeout({ promise: healed, timeoutMs: 5_000, label: "bootstrapped quota recovery" });
    const record = await new FileQuotaRecoveryStore(
      path.join(host.openkalsHome, "quota-recovery"),
    ).get(`agent:${source.id}`);
    expect(record).toMatchObject({
      phase: "healed",
      taskId: "original-request",
      switches: 1,
      target: { provider: "claude", model: "haiku" },
    });
    await client.connect();
    const snapshot = await client.fetchAgents();
    expect(snapshot.entries.find((entry) => entry.agent.id === source.id)?.agent).toMatchObject({
      id: source.id,
      provider: "claude",
      model: "haiku",
      workspaceId,
    });
    expect(manager.getAgent(source.id)?.config).toMatchObject({
      systemPrompt: "Retain the approved role.",
      openkalsTools: "none",
    });
    expect(
      (await manager.getTimelineRows(source.id)).filter(
        (row) =>
          row.item.type === "user_message" && row.item.clientMessageId === "original-request",
      ),
    ).toHaveLength(1);
  } finally {
    unsubscribe();
    await setup.close();
    await client.close();
    await host.close();
  }
});

test("the daemon obtains CoWorker admission through a real plugin process before native startup", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "quota-coworker-plugin-"));
  await writeFile(
    path.join(directory, "openkals-plugin.json"),
    JSON.stringify({ id: "coworker-owner-test" }),
  );
  await writeFile(
    path.join(directory, "index.ts"),
    `
import {defineRpc,type PluginContext} from "@openkals/plugin";
import {AGENT_RECOVERY_OWNER_RPC,AgentRecoveryOwnerRequestSchema,AgentRecoveryOwnerReplySchema} from "@openkals/plugin/server";
import {writeFile} from "node:fs/promises";
import path from "node:path";
const owner=defineRpc({name:AGENT_RECOVERY_OWNER_RPC,input:AgentRecoveryOwnerRequestSchema,output:AgentRecoveryOwnerReplySchema});
export default function contribute(plugin:PluginContext){
 plugin.handle(owner,async(input,context)=>{
  if(context.caller!==null)return {kind:"blocked",reason:"owner_not_checked",message:"Daemon-only admission."};
  if(!context.host)throw Error("No trusted host context");
  await writeFile(path.join(context.host.home,"coworker-owner-"+input.operation+".json"),JSON.stringify(input));
  if(input.operation==="settle")return {kind:"recorded"};
  return {kind:"ready",revision:"captured-role",allowedModels:["claude/haiku"]};
 });return ()=>undefined;
}`,
  );
  const clients = createTestAgentClients({ supportsMcpServers: true });
  const sourceCreate = clients.codex!.createSession.bind(clients.codex!);
  clients.codex!.createSession = async (...args) => {
    const session = await sourceCreate(...args);
    session.startTurn = async () => {
      throw new Error("Usage limit reached");
    };
    return session;
  };
  const catalog = clients.claude!.fetchCatalog.bind(clients.claude!);
  clients.claude!.fetchCatalog = async (...args) => ({
    ...(await catalog(...args)),
    authStatus: "authenticated",
  });
  const host = await createTestopenKalsDaemon({
    agentClients: clients,
    pluginsEnabled: false,
    providerOverrides: Object.fromEntries(
      BUILTIN_PROVIDER_IDS.map((id) => [id, { enabled: ["codex", "claude"].includes(id) }]),
    ),
  });
  const client = new DaemonClient({ url: `ws://127.0.0.1:${host.port}/ws`, appVersion: "2.6.24" });
  const manager = host.daemon.agentManager;
  let unsubscribe = () => {};
  try {
    expect(host.port).not.toBe(6767);
    await client.connect();
    await client.fetchAgents();
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(directory);
    const created = await client.createWorkspace({
      source: { kind: "directory", path: host.openkalsHome },
    });
    if (!created.workspace) throw new Error(created.error ?? "No workspace");
    const targetCreate = clients.claude!.createSession.bind(clients.claude!);
    let nativeStarts = 0;
    clients.claude!.createSession = async (...args) => {
      const receipt = JSON.parse(
        await readFile(path.join(host.openkalsHome, "coworker-owner-admit.json"), "utf8"),
      );
      expect(receipt).toMatchObject({
        operation: "admit",
        targetModel: "claude/haiku",
        ownerId: "coworker-one",
      });
      nativeStarts++;
      return targetCreate(...args);
    };
    const source = await manager.createAgent(
      {
        provider: "codex",
        cwd: host.openkalsHome,
        model: "gpt-6-luna",
        modeId: "full-access",
        systemPrompt: "Preserve the coworker role and checklist.",
      },
      undefined,
      {
        workspaceId: created.workspace.id,
        openkalsTools: "none",
        labels: {
          "openkals.coworker.run-id": "coworker-one",
          "openkals.coworker.plugin-id": "coworker-owner-test",
        },
      },
    );
    const healed = new Promise<void>((resolve) => {
      unsubscribe = manager.subscribe(
        (event) => {
          if (
            event.type === "agent_stream" &&
            event.agentId === source.id &&
            event.event.type === "timeline" &&
            event.event.item.type === "assistant_message" &&
            event.event.item.text.startsWith("[Healer] Continuing with claude")
          )
            resolve();
        },
        { replayState: false },
      );
    });
    await startAgentRun(manager, source.id, "Finish my coworker report.", createTestLogger(), {
      runOptions: { clientMessageId: "coworker-task" },
    });
    await withTimeout({
      promise: healed,
      timeoutMs: 8_000,
      label: "real-plugin coworker recovery",
    });
    expect(nativeStarts).toBe(1);
    const captured = await host.daemon.agentStorage.get(source.id);
    expect(captured?.recoveryHandoffs).toHaveLength(1);
    const continued = captured!.recoveryHandoffs![0] as { requestId: string };
    await expect
      .poll(
        () =>
          client.inspectRecoveryTurnResult({
            agentId: source.id,
            handoffRequestId: continued.requestId,
          }),
        { timeout: 5000 },
      )
      .toMatchObject({ kind: "recorded", receipt: { outcome: "completed", agentId: source.id } });
    expect(manager.getAgent(source.id)).toMatchObject({
      provider: "claude",
      workspaceId: created.workspace.id,
      config: { systemPrompt: "Preserve the coworker role and checklist.", openkalsTools: "none" },
    });
    const settle = JSON.parse(
      await readFile(path.join(host.openkalsHome, "coworker-owner-settle.json"), "utf8"),
    ) as AgentRecoveryOwnerRequest;
    expect(settle).toMatchObject({
      operation: "settle",
      outcome: "healed",
      targetModel: "claude/haiku",
    });
    expect(
      await client.invokePluginRpc("coworker-owner-test", AGENT_RECOVERY_OWNER_RPC, {
        ...settle,
        operation: "inspect",
        outcome: undefined,
        targetModel: undefined,
        message: undefined,
      }),
    ).toMatchObject({ kind: "blocked", reason: "owner_not_checked" });
  } finally {
    unsubscribe();
    await client.close();
    await host.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test.each([
  "completed",
  "failed",
  "canceled",
  "completed_then_stopped",
  "completed_then_cold_stopped",
] as const)(
  "saved %s continuation result is readable over a cold daemon with every provider disabled and zero native calls",
  async (scenario) => {
    const outcome =
      scenario === "completed_then_stopped" || scenario === "completed_then_cold_stopped"
        ? "completed"
        : scenario;
    const root = await mkdtemp(path.join(tmpdir(), "quota-cold-evidence-"));
    const clients = createTestAgentClients({
      supportsMcpServers: true,
      holdTurnAfterStart: () => outcome === "canceled",
    });
    const create = clients.codex!.createSession.bind(clients.codex!);
    clients.codex!.createSession = async (...args) => {
      const session = await create(...args);
      session.startTurn = async () => {
        throw Error("Usage limit reached");
      };
      return session;
    };
    const targetCreate = clients.claude!.createSession.bind(clients.claude!);
    clients.claude!.createSession = async (...args) => {
      const session = await targetCreate(...args),
        subscribe = session.subscribe.bind(session);
      session.subscribe = (callback) => {
        let part = 0;
        return subscribe((event) => {
          if (
            event.type === "timeline" &&
            event.item.type === "assistant_message" &&
            event.item.source !== "system"
          )
            callback({
              ...event,
              item: { ...event.item, text: part++ === 0 ? '{"ok":' : "true}" },
            });
          else if (event.type === "turn_completed" && outcome === "failed")
            callback({
              type: "turn_failed",
              provider: event.provider,
              turnId: event.turnId,
              error: "Replacement check failed",
            });
          else callback(event);
        });
      };
      return session;
    };
    const catalog = clients.claude!.fetchCatalog.bind(clients.claude!);
    clients.claude!.fetchCatalog = async (...args) => ({
      ...(await catalog(...args)),
      authStatus: "authenticated",
    });
    let host = await createTestopenKalsDaemon({
      openkalsHomeRoot: root,
      cleanup: false,
      agentClients: clients,
      pluginsEnabled: false,
      providerOverrides: Object.fromEntries(
        BUILTIN_PROVIDER_IDS.map((id) => [id, { enabled: ["codex", "claude"].includes(id) }]),
      ),
    });
    let client = new DaemonClient({ url: `ws://127.0.0.1:${host.port}/ws`, appVersion: "2.6.27" });
    let unsubscribe = () => {};
    try {
      await client.connect();
      // Floating legacy agents acquire a workspace during cold backfill; normal new chats already own one.
      const workspace = await client.createWorkspace({
        source: { kind: "directory", path: host.openkalsHome },
      });
      const source = await host.daemon.agentManager.createAgent(
        { provider: "codex", cwd: host.openkalsHome, model: "gpt-6-luna", modeId: "full-access" },
        undefined,
        { openkalsTools: "none", workspaceId: workspace.workspace!.id },
      );
      const healed = new Promise<void>((resolve) => {
        unsubscribe = host.daemon.agentManager.subscribe(
          (event) => {
            if (
              event.type === "agent_stream" &&
              event.agentId === source.id &&
              event.event.type === "timeline" &&
              event.event.item.type === "assistant_message" &&
              event.event.item.text.startsWith("[Healer] Continuing with claude")
            )
              resolve();
          },
          { replayState: false },
        );
      });
      await startAgentRun(
        host.daemon.agentManager,
        source.id,
        "Keep this same task",
        createTestLogger(),
        { runOptions: { clientMessageId: "original-task" } },
      ).catch(() => {});
      await withTimeout({ promise: healed, timeoutMs: 10000, label: "cold evidence setup" });
      const warm = await host.daemon.agentStorage.get(source.id);
      expect(warm?.recoveryHandoffs).toHaveLength(1);
      const receipt = warm!.recoveryHandoffs![0] as { requestId: string };
      const expected = await client.inspectRecoveryHandoff({
        agentId: source.id,
        handoffRequestId: receipt.requestId,
      });
      expect(expected).toMatchObject({
        kind: "recorded",
        receipts: [
          {
            agentId: source.id,
            source: { binding: "codex/gpt-6-luna", stopped: true },
            target: { binding: "claude/haiku", acknowledged: true },
          },
        ],
      });
      if (outcome === "canceled") await client.cancelAgent(source.id);
      await expect
        .poll(
          () =>
            client.inspectRecoveryTurnResult({
              agentId: source.id,
              handoffRequestId: receipt.requestId,
            }),
          { timeout: 5000 },
        )
        .toMatchObject({ kind: "recorded", receipt: { outcome, turnId: expect.any(String) } });
      const terminal = await client.inspectRecoveryTurnResult({
        agentId: source.id,
        handoffRequestId: receipt.requestId,
      });
      if (outcome !== "canceled")
        expect(terminal).toMatchObject({
          kind: "recorded",
          receipt: {
            resultText: '{"ok":true}',
            error: outcome === "failed" ? "Replacement check failed" : null,
          },
        });
      if (scenario === "completed_then_stopped") await client.cancelAgent(source.id);
      unsubscribe();
      await client.close();
      await host.close();
      const nativeCalls: string[] = [];
      const coldClients = createTestAgentClients();
      for (const [provider, agentClient] of Object.entries(coldClients)) {
        agentClient.createSession = async () => {
          nativeCalls.push(`${provider}:create`);
          throw Error("Read-only inspection cannot create a runtime");
        };
        agentClient.resumeSession = async () => {
          nativeCalls.push(`${provider}:resume`);
          throw Error("Read-only inspection cannot resume a runtime");
        };
        agentClient.fetchCatalog = async () => {
          nativeCalls.push(`${provider}:catalog`);
          throw Error("Read-only inspection cannot probe models");
        };
      }
      host = await createTestopenKalsDaemon({
        openkalsHomeRoot: root,
        cleanup: false,
        agentClients: coldClients,
        pluginsEnabled: false,
        providerOverrides: Object.fromEntries(
          BUILTIN_PROVIDER_IDS.map((id) => [id, { enabled: false }]),
        ),
      });
      client = new DaemonClient({ url: `ws://127.0.0.1:${host.port}/ws`, appVersion: "2.6.27" });
      await client.connect();
      if (scenario === "completed_then_cold_stopped") await client.cancelAgent(source.id);
      const before = await host.daemon.agentStorage.get(source.id);
      expect(
        await client.inspectRecoveryHandoff({
          agentId: source.id,
          handoffRequestId: receipt.requestId,
        }),
      ).toEqual(expected);
      expect(
        await client.inspectRecoveryHandoff({
          agentId: source.id,
          handoffRequestId: "not-recorded",
        }),
      ).toEqual({ kind: "not_recorded", reason: "missing_receipt" });
      expect(
        await client.inspectRecoveryTurnResult({
          agentId: source.id,
          handoffRequestId: receipt.requestId,
        }),
      ).toEqual(terminal);
      expect(
        await client.inspectRecoveryTurnResult({
          agentId: source.id,
          handoffRequestId: "not-recorded",
        }),
      ).toEqual({ kind: "not_recorded", reason: "missing_receipt" });
      const retained = await client.inspectRetainedRecoveryTurn({
        agentId: source.id,
        handoffRequestId: receipt.requestId,
      });
      if (scenario === "completed")
        expect(retained, JSON.stringify(retained)).toMatchObject({
          kind: "retained",
          receipt: { outcome: "completed" },
          goal: { kind: "none" },
        });
      else
        expect(retained).toEqual({
          kind: "not_recorded",
          reason:
            scenario === "completed_then_stopped" || scenario === "completed_then_cold_stopped"
              ? "ownership_changed"
              : "result_not_completed",
        });
      expect(await host.daemon.agentStorage.get(source.id)).toEqual(before);
      expect(nativeCalls).toEqual([]);
    } finally {
      unsubscribe();
      await client.close();
      await host.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);
