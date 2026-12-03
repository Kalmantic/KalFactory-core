import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { fileURLToPath } from "node:url";
import { BUILTIN_PROVIDER_IDS } from "@openkals/protocol/provider-manifest";
import { createTestAgentClients } from "../../../server/src/server/test-utils/fake-agent-client.js";
import { createTestopenKalsDaemon } from "../../../server/src/server/test-utils/openkals-daemon.js";
import { DaemonClient } from "../../../server/src/server/test-utils/daemon-client.js";

const root = await mkdtemp(path.join(tmpdir(), "coworker-recovery-ui-"));
process.env.OPENKALS_HOME = path.join(root, ".openkals");
const origin = path.join(root, "origin"),
  outputs = path.join(root, "outputs");
await mkdir(origin);
await mkdir(outputs);
const clients = createTestAgentClients({
  supportsMcpServers: true,
  holdTurnAfterStart: () => true,
});
let sourceStopped = false,
  targetCreates = 0;
const sourceCreate = clients.codex!.createSession.bind(clients.codex!);
clients.codex!.createSession = async (...args) => {
  // Draft feature discovery has no launch context and is not a worker runtime.
  if (!args[1]) return sourceCreate(...args);
  const session = await sourceCreate(...args),
    close = session.close.bind(session);
  session.startTurn = async () => {
    await writeFile(
      path.join(args[0].cwd, "Outputs/partial.md"),
      "Retained incomplete fixture work.",
    );
    throw new Error("Usage limit reached");
  };
  session.close = async () => {
    await close();
    sourceStopped = true;
  };
  return session;
};
clients.codex!.fetchCatalog = async () => ({
  models: [{ provider: "codex", id: "gpt-5.4-mini", label: "Mini" }],
  modes: [{ id: "full-access", label: "Full access", isUnattended: true }],
  authStatus: "authenticated",
});
clients.claude!.fetchCatalog = async () => ({
  models: [{ provider: "claude", id: "haiku", label: "Haiku" }],
  modes: [{ id: "bypassPermissions", label: "Bypass", isUnattended: true }],
  authStatus: "authenticated",
});
const targetCreate = clients.claude!.createSession.bind(clients.claude!);
clients.claude!.createSession = async (...args) => {
  if (args[1]) {
    assert.equal(sourceStopped, true);
    targetCreates++;
  }
  return targetCreate(...args);
};
const host = await createTestopenKalsDaemon({
  logger: pino({ level: "warn" }),
  openkalsHomeRoot: root,
  agentClients: clients,
  pluginsEnabled: false,
  mcpEnabled: false,
  corsAllowedOrigins: [`http://localhost:${process.env.E2E_METRO_PORT}`],
  providerOverrides: Object.fromEntries(
    BUILTIN_PROVIDER_IDS.map((id) => [id, { enabled: ["claude", "codex"].includes(id) }]),
  ),
});
assert.notEqual(host.port, 6767);
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  await host.close();
  await rm(root, { recursive: true, force: true });
  process.exit(0);
}
process.on("disconnect", () => {
  void shutdown();
});
process.on("SIGTERM", () => {
  void shutdown();
});
process.on("message", (message) => {
  if (message === "summary")
    process.send?.({
      type: "summary",
      sourceStopped,
      targetCreates,
      agents: host.daemon.agentManager.listAgents().map((a) => ({
        id: a.id,
        provider: a.provider,
        model: a.config.model,
        workspaceId: a.workspaceId,
        owner: a.owner,
        internal: a.internal,
        lifecycle: a.lifecycle,
        labels: a.labels,
        historyPrimed: a.historyPrimed,
        recoveryContextComplete: a.recoveryContextComplete,
        lastSettledTurn: a.lastSettledTurn,
        lastError: a.lastError,
      })),
    });
  if (message === "shutdown") void shutdown();
});
const setup = new DaemonClient({ url: `ws://127.0.0.1:${host.port}/ws`, appVersion: "2.6.24" });
try {
  await setup.connect();
  await setup.fetchAgents();
  await setup.patchDaemonConfig({ pluginsEnabled: true });
  await setup.installDirectoryPlugin(
    process.env.OPENKALS_COWORKER_PLUGIN_SOURCE ??
      fileURLToPath(new URL("../../../../../Software-Factory-Plugins", import.meta.url)),
  );
  const serverId = setup.getLastServerInfoMessage()!.serverId;
  await setup.close();
  process.send?.({ type: "ready", port: host.port, serverId, origin, outputs, root });
} catch (error) {
  console.error(error);
  await setup.close().catch(() => undefined);
  await host.close();
  process.exit(1);
}
