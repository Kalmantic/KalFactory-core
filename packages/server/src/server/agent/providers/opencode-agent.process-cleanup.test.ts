import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { OpenCodeAgentClient } from "./opencode-agent.js";
import {
  TestOpenCodeClient,
  TestOpenCodeHarness,
} from "./opencode/test-utils/test-opencode-harness.js";
import { AgentManager } from "../agent-manager.js";
import { AgentStorage } from "../agent-storage.js";

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

async function fixture(failRelease = true) {
  const cwd = await mkdtemp(path.join(tmpdir(), "openkals-opencode-fence-"));
  homes.push(cwd);
  const runtime = new TestOpenCodeHarness();
  const sdk = new TestOpenCodeClient();
  runtime.enqueueClient(sdk);
  const acquire = runtime.acquireDedicated.bind(runtime);
  runtime.acquireDedicated = async (env) => {
    const result = await acquire(env);
    return {
      ...result,
      release: async () => {
        await result.release();
        if (failRelease)
          throw new Error(
            "OpenCode helper process-tree cleanup is unconfirmed. Inspect remaining work before retrying.",
          );
      },
    };
  };
  const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
    serverManager: runtime,
    createClient: runtime.createClient,
  });
  return { cwd, runtime, sdk, client };
}

test("failed dedicated helper shutdown marks the OpenCode persistence handle", async () => {
  const { cwd, runtime, client } = await fixture();
  const session = await client.createSession(
    { provider: "opencode", cwd, model: "opencode/cheap-fixture" },
    { agentId: "owned-agent", env: { OPENKALS_AGENT_ID: "owned-agent" } },
  );
  expect(runtime.acquisitions.map((entry) => entry.kind)).toEqual(["dedicated"]);
  await expect(session.close()).rejects.toThrow(
    "OpenCode helper process-tree cleanup is unconfirmed",
  );
  expect(session.describePersistence()).toMatchObject({
    provider: "opencode",
    metadata: { model: "opencode/cheap-fixture", runtimeCleanupUnconfirmed: true },
  });
  await session.close();
  expect(session.describePersistence()?.metadata?.runtimeCleanupUnconfirmed).toBe(true);
  expect(runtime.acquisitions[0]?.releaseCount).toBe(1);
});

test("a held OpenCode handle cannot acquire a replacement helper on resume", async () => {
  const { cwd, runtime, sdk, client } = await fixture(false);
  await expect(
    client.resumeSession(
      {
        provider: "opencode",
        sessionId: "held",
        nativeHandle: "held",
        metadata: { cwd, model: "opencode/cheap-fixture", runtimeCleanupUnconfirmed: true },
      },
      { model: "opencode/other-fixture" },
    ),
  ).rejects.toThrow("OpenCode helper process-tree cleanup is unconfirmed");
  expect(runtime.acquisitions).toEqual([]);
  expect(runtime.clientCreations).toEqual([]);
  expect(sdk.calls.sessionPromptAsync).toEqual([]);
});

test("archive persists the real OpenCode close fence after the display error is cleared", async () => {
  const { cwd, runtime, client } = await fixture();
  client.isAvailable = async () => true;
  const logger = createTestLogger();
  const storagePath = path.join(cwd, "agents");
  const storage = new AgentStorage(storagePath, logger);
  const manager = new AgentManager({ clients: { opencode: client }, registry: storage, logger });
  const agent = await manager.createAgent(
    { provider: "opencode", cwd, model: "opencode/cheap-fixture" },
    undefined,
    { workspaceId: "wks_0000000000000001" },
  );
  try {
    await expect(manager.archiveAgent(agent.id)).rejects.toThrow(
      "OpenCode helper process-tree cleanup is unconfirmed",
    );
    await manager.flush();
    await storage.flush();
    const record = await new AgentStorage(storagePath, logger).get(agent.id);
    expect(record).toMatchObject({
      lastStatus: "closed",
      archivedAt: expect.any(String),
      config: { model: "opencode/cheap-fixture" },
      persistence: { metadata: { runtimeCleanupUnconfirmed: true } },
    });
    if (!record?.persistence) throw new Error("Missing saved owner");
    const { lastError: _lastError, ...cleared } = record;
    await storage.upsert(cleared);
    await storage.flush();
    const restored = await new AgentStorage(storagePath, logger).get(agent.id);
    expect(restored?.persistence?.metadata?.runtimeCleanupUnconfirmed).toBe(true);
    if (!restored?.persistence) throw new Error("Missing restored owner");
    const acquired = runtime.acquisitions.length;
    await expect(
      client.resumeSession(restored.persistence, { model: "opencode/other-fixture" }),
    ).rejects.toThrow("OpenCode helper process-tree cleanup is unconfirmed");
    expect(runtime.acquisitions).toHaveLength(acquired);
    expect(runtime.acquisitions.filter((entry) => entry.kind === "dedicated")).toHaveLength(1);
  } finally {
    await manager.flush();
    await storage.flush();
  }
});

test("a confirmed close leaves an ordinary OpenCode session resumable on its selected model", async () => {
  const { cwd, runtime, client } = await fixture(false);
  const session = await client.createSession(
    { provider: "opencode", cwd, model: "opencode/cheap-fixture" },
    { agentId: "clean-agent", env: { OPENKALS_AGENT_ID: "clean-agent" } },
  );
  await session.close();
  const handle = session.describePersistence();
  if (!handle) throw new Error("Missing persistence handle");
  expect(handle.metadata?.runtimeCleanupUnconfirmed).toBeUndefined();
  const resumed = await client.resumeSession(handle);
  expect(resumed.describePersistence()?.metadata?.model).toBe("opencode/cheap-fixture");
  expect(runtime.acquisitions).toHaveLength(2);
  await resumed.close();
});
