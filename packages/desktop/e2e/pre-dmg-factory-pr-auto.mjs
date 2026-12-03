import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
const core = fileURLToPath(new URL("../../../", import.meta.url));
const plugin = path.resolve(core, "../Software-Factory-Plugins");
const root = await mkdtemp(path.join(tmpdir(), "software-factory-native-auto-"));
const evidence =
  process.env.OPENKALS_PRE_DMG_EVIDENCE_DIR ??
  (await mkdtemp(path.join(tmpdir(), "software-factory-pre-dmg-evidence-")));
await mkdir(evidence, { recursive: true });
process.env.OPENKALS_HOME = path.join(root, "home");
process.env.OPENKALS_PLUGIN_DIRECTORY = plugin;
const load = (base, file) => import(pathToFileURL(path.join(base, file)).href);
const [
  { default: pino },
  { WebSocket, WebSocketServer },
  { z },
  { DaemonClient },
  { createopenKalsApi },
  { createTestopenKalsDaemon },
  { CodexAppServerAgentClient },
  { createOpenKalsAgentHost },
  { createOpenKalsStationExecutor },
  { loadProviderCapabilities, withBindingCapabilities },
  { createProviderHealthTracker },
  { createNativeWorkflowEngine, createEngineContext },
  { softwareApplicationPreset, softwarePrPreset },
] = await Promise.all([
  load(core, "node_modules/pino/pino.js"),
  load(core, "node_modules/ws/wrapper.mjs"),
  load(core, "node_modules/zod/index.js"),
  load(core, "packages/client/src/daemon-client.ts"),
  load(core, "packages/client/src/index.ts"),
  load(core, "packages/server/src/server/test-utils/openkals-daemon.ts"),
  load(core, "packages/server/src/server/agent/providers/codex-app-server-agent.ts"),
  load(plugin, "src/execution/openkals-agent-host.server.ts"),
  load(plugin, "src/execution/openkals-station.server.ts"),
  load(plugin, "src/harness/provider-capabilities.server.ts"),
  load(plugin, "src/harness/provider-health.server.ts"),
  load(plugin, "src/engine/native-engine.server.ts"),
  load(plugin, "src/assemblies/presets.shared.ts"),
]);
const report = {
  root,
  scope:
    "Native Factory/PR engine and production station executor, two-station approved test plans, actual Codex Luna Auto turns. Excludes UI intake, remote GitHub fetch and full product/browser verification.",
  model: "gpt-6-luna",
  mode: "auto",
  thinking: "low",
  expensiveModelsAllowed: false,
  production6767Touched: false,
  passed: false,
  phases: [],
  permissions: [],
  error: null,
};
let hostServer;
const daemon = await createTestopenKalsDaemon({
  desktopManaged: true,
  cleanup: false,
  openkalsHomeRoot: process.env.OPENKALS_HOME,
  mcpEnabled: false,
  onTestWebSocketServerReady: (server) => {
    hostServer = server;
  },
  agentClients: { codex: new CodexAppServerAgentClient(pino({ level: "silent" })) },
  providerOverrides: Object.fromEntries(
    ["claude", "pi", "opencode", "copilot", "omp", "agy"].map((id) => [id, { enabled: false }]),
  ),
});
assert.notEqual(daemon.port, 6767);
const wire = new WebSocketServer({ host: "127.0.0.1", port: 0 });
await once(wire, "listening");
wire.on("connection", (socket) => void hostServer.attachPluginSocket("software-factory", socket));
const client = new DaemonClient({
  url: `ws://127.0.0.1:${wire.address().port}`,
  clientId: "plugin:software-factory",
  appVersion: JSON.parse(await readFile(path.join(core, "package.json"), "utf8")).version,
  reconnect: { enabled: false },
  webSocketFactory: (url, options) =>
    new WebSocket(url, options?.protocols, { headers: options?.headers }),
});
let activeRun;
try {
  await client.connect();
  await client.fetchAgents({ subscribe: { subscriptionId: "native-auto" } });
  client.on((event) => {
    if (event.type === "agent_permission_request")
      report.permissions.push({ agentId: event.agentId, name: event.request.name });
  });
  const api = createopenKalsApi(client);
  const base = createOpenKalsAgentHost(api);
  const created = [];
  const host = {
    ...base,
    async create(input) {
      assert.equal(input.provider, "codex/gpt-6-luna");
      assert.equal(input.modeId, "auto");
      const handle = await base.create(input);
      created.push({ id: handle.id, mode: input.modeId, provider: input.provider });
      return handle;
    },
  };
  for (const [name, preset] of [
    ["Factory", softwareApplicationPreset],
    ["PR", softwarePrPreset],
  ]) {
    const cwd = path.join(root, name.toLowerCase());
    await mkdir(cwd);
    execFileSync("git", ["init", "--initial-branch=main"], { cwd, stdio: "ignore" });
    await writeFile(path.join(cwd, "README.md"), "# Isolated automatic-mode regression\n");
    execFileSync("git", ["add", "README.md"], { cwd });
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Regression",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "-qm",
        "initial",
      ],
      { cwd },
    );
    const binding = "codex/gpt-6-luna";
    const classes = { [binding]: "codex" };
    const executor = createOpenKalsStationExecutor({
      host,
      capabilities: withBindingCapabilities(loadProviderCapabilities(), classes),
      health: createProviderHealthTracker({ cooldownMs: 60000 }),
      pool: [binding],
      factoryId: "factory_auto_" + name.toLowerCase(),
      cwd,
      maxProviderAttempts: 1,
      modeIdFor: () => "auto",
      thinkingOptionIdFor: () => "low",
      resultSchema: z.object({ ok: z.literal(true) }),
      stationGuidance: async () => ({
        verification: "Run only the tiny local assertion requested by this test.",
        handoff: "Return the requested JSON receipt and stop.",
        skills: [],
      }),
    });
    const resultEvents = [];
    const observed = {
      ...executor,
      async run(request, signal) {
        const result = await executor.run(request, signal);
        resultEvents.push({
          station: request.stationId,
          exitStatus: result.exitStatus,
          rawText: result.rawText,
          binding: result.binding,
        });
        return result;
      },
    };
    const assembly = preset({
      packDigest: "sha256:" + "1".repeat(64),
      defaultMakerProvider: binding,
      documentationProvider: binding,
      providerPool: [binding],
      resolvedProviderClasses: classes,
      governorModeId: "auto",
      makerModeId: "auto",
      checkerModeId: "auto",
    });
    assembly.failover = {
      ...assembly.failover,
      automaticWithinProviderPool: false,
      maxProviderAttemptsPerStation: 1,
    };
    const marker = name.toLowerCase() + "-auto-ok";
    const engine = createNativeWorkflowEngine();
    activeRun = await engine.start(
      {
        factoryId: "factory_auto_" + name.toLowerCase(),
        assembly,
        cwd,
        goal: `Create proof.txt containing exactly ${marker} followed by a newline, then independently check its bytes. This is a tiny no-login automatic-mode regression; do no other work.`,
        plan: {
          revision: 1,
          resolvedAssurance: "single_path",
          stations: [
            {
              stationId: "station_implementation",
              role: "implementation",
              skillId: "implementation",
              provider: binding,
              independenceClass: "codex",
              providerPin: "required",
              authority: "write",
              parallelizable: false,
              reviewsOutput: null,
              instructions: `Create proof.txt with exactly ${marker} and a newline. Do not delegate, install packages or start services. Return exactly {"ok":true} and stop.`,
            },
            {
              stationId: "station_checking",
              role: "checking",
              skillId: "checker",
              provider: binding,
              independenceClass: "codex",
              providerPin: "required",
              authority: "verify",
              parallelizable: false,
              reviewsOutput: "implementation",
              instructions: `Read proof.txt and run a Node assertion verifying its bytes are exactly ${JSON.stringify(marker + "\n")}. Do not modify any file. If correct return exactly {"ok":true}, otherwise return {"ok":false}. Stop after the receipt.`,
            },
          ],
        },
      },
      createEngineContext(observed),
    );
    const timeout = setTimeout(() => {
      void activeRun
        .command({
          id: "cmd_auto_deadline",
          expectedRevision: activeRun.snapshot().revision,
          kind: "abort",
        })
        .catch(() => {});
    }, 120000);
    try {
      await activeRun.done;
    } finally {
      clearTimeout(timeout);
    }
    const snapshot = activeRun.snapshot();
    const phase = {
      name,
      mode: assembly.mode,
      tasks: snapshot.tasks.map((t) => ({ id: t.id, status: t.status, provider: t.provider })),
      events: resultEvents,
    };
    report.phases.push(phase);
    console.log(JSON.stringify(phase));
    assert(
      snapshot.tasks.every((t) => t.status === "completed"),
      `${name} native station graph did not complete`,
    );
    assert.equal(await readFile(path.join(cwd, "proof.txt"), "utf8"), marker + "\n");
    await activeRun.dispose();
    activeRun = null;
  }
  report.agents = created;
  for (const agent of created) {
    const current = (await client.fetchAgent({ agentId: agent.id })).agent;
    assert.equal(current.model, "gpt-6-luna");
    assert.equal(current.currentModeId, "auto");
    await client.archiveAgent(agent.id);
  }
  assert.equal(report.permissions.length, 0, "Automatic stations raised manual tool approvals");
  report.passed = true;
  console.log(
    "Native Factory and PR automatic-mode station execution passed with GPT-6-Luna only.",
  );
} catch (error) {
  report.error = String(error.stack || error);
  console.error(error);
  process.exitCode = 1;
} finally {
  if (activeRun) await activeRun.dispose();
  await client.close();
  await new Promise((resolve) => wire.close(resolve));
  await daemon.close();
  await writeFile(
    path.join(evidence, "factory-pr-auto.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
}
