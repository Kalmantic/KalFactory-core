// Real packaged daemon/SDK/storage and bundled Factory admission across restart.
// The OpenCode SDK and helper shutdown are controlled; no model calls are allowed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

async function verifyStationFence(app, evidence, fixture) {
  const modules = path.join(app, "Contents/Resources/app.asar/node_modules");
  const server = path.join(modules, "@openkals/server/dist/server/server");
  const root = await mkdtemp(path.join(tmpdir(), "openkals-mounted-opencode-fence-"));
  const home = path.join(root, "home");
  const project = path.join(root, "project");
  const staticDir = path.join(root, "static");
  await Promise.all([home, project, staticDir].map((directory) => mkdir(directory)));
  const priorHome = process.env.OPENKALS_HOME;
  process.env.OPENKALS_HOME = home;
  const receipt = {
    passed: false,
    runtime: { execPath: process.execPath, electron: process.versions.electron, pid: process.pid },
    bundledServer: server,
    bundledFactory: path.join(app, "Contents/Resources/plugins/software-factory"),
    modelCalls: 0,
    privateListens: [],
    scope:
      "Real packaged private-daemon WebSocket/SDK and file storage across a full daemon restart, then bundled Factory admission. OpenCode vendor SDK and helper termination are controlled. No real OpenCode model/session or automatic orphan recovery claim.",
  };
  let daemon;
  let api;
  let cleanupFailure;
  try {
    const load = (file) => import(pathToFileURL(file).href);
    const { createopenKalsDaemon } = await load(path.join(server, "bootstrap.js"));
    const { OpenCodeAgentClient } = await load(
      path.join(server, "agent/providers/opencode-agent.js"),
    );
    const { AgentStorage } = await load(path.join(server, "agent/agent-storage.js"));
    const { createopenKalsClient } = await load(
      path.join(modules, "@openkals/client/dist/index.js"),
    );
    const { default: pino } = await load(path.join(modules, "pino/pino.js"));
    const {
      TestOpenCodeHarness,
      TestOpenCodeClient,
      createOpenKalsAgentHost,
      createOpenKalsStationExecutor,
      StationExecutorError,
      loadProviderCapabilities,
      createProviderHealthTracker,
    } = await load(fixture);
    const logger = pino({ level: "silent" });
    const runtime = new TestOpenCodeHarness();
    const acquire = runtime.acquireDedicated.bind(runtime);
    runtime.acquireDedicated = async (env) => {
      const acquired = await acquire(env);
      return {
        ...acquired,
        release: async () => {
          await acquired.release();
          throw new Error(
            "OpenCode helper process-tree cleanup is unconfirmed. Inspect remaining work before retrying.",
          );
        },
      };
    };
    const makeProvider = () => {
      const provider = new OpenCodeAgentClient(logger, undefined, {
        serverManager: runtime,
        resolveHomeDir: () => path.join(home, "opencode-home"),
        createClient: (options) => {
          const sdk = new TestOpenCodeClient();
          sdk.providerListResponse = {
            data: {
              connected: ["opencode"],
              all: [
                {
                  id: "opencode",
                  name: "Controlled zero-model fixture",
                  source: "api",
                  models: {
                    "cheap-fixture": { name: "Controlled fixture", limit: { context: 32000 } },
                  },
                },
              ],
            },
          };
          sdk.sessionPromptAsyncImplementation = async () => {
            receipt.modelCalls++;
            assert.fail("Model calls are forbidden in this proof");
          };
          runtime.enqueueClient(sdk);
          return runtime.createClient(options);
        },
      });
      provider.isAvailable = async () => true;
      return provider;
    };
    const connect = async () => {
      daemon = await createopenKalsDaemon(
        {
          listen: "127.0.0.1:0",
          openkalsHome: home,
          corsAllowedOrigins: [],
          hostnames: true,
          mcpEnabled: false,
          mcpDebug: false,
          staticDir,
          agentClients: { opencode: makeProvider() },
          agentStoragePath: path.join(home, "agents"),
          relayEnabled: false,
          appBaseUrl: "https://openfactoryai-pair.web.app",
        },
        logger,
      );
      await daemon.start();
      const target = daemon.getListenTarget();
      assert.ok(target?.type === "tcp" && target.port !== 6767);
      receipt.privateListens.push(`127.0.0.1:${target.port}`);
      api = createopenKalsClient({
        url: `ws://127.0.0.1:${target.port}/ws`,
        appVersion: "2.6.10",
        reconnect: { enabled: false },
      });
      await api.connect();
    };
    await connect();
    const workspace = await api.workspaces.create({
      source: { kind: "directory", path: project },
      title: "Cleanup fence proof",
    });
    const agent = await api.agents.create({
      config: { provider: "opencode/opencode/cheap-fixture" },
      cwd: project,
      workspaceId: workspace.id,
      openkalsTools: "none",
      labels: {
        "openkals.factory.id": "factory_mounted_opencode_fence",
        "openkals.factory.station": "station_implementation",
        "openkals.factory.generation": "1",
      },
    });
    await assert.rejects(agent.archive(), /OpenCode helper process-tree cleanup is unconfirmed/);
    await api.close();
    api = undefined;
    await daemon.stop();
    daemon = undefined;
    const storage = new AgentStorage(path.join(home, "agents"), logger);
    const record = await storage.get(agent.id);
    assert.equal(record?.persistence?.metadata?.runtimeCleanupUnconfirmed, true);
    const { lastError: _displayError, ...cleared } = record;
    await storage.upsert(cleared);
    await storage.flush();
    await connect();
    const history = await api.agents.listHistory({
      filter: { includeArchived: true },
      page: { limit: 200 },
    });
    const restored = history.entries.find((entry) => entry.agent.id === agent.id)?.agent;
    assert.equal(restored?.persistence?.metadata?.runtimeCleanupUnconfirmed, true);
    assert.ok(restored?.archivedAt);
    assert.equal(restored?.lastError, undefined);
    let creates = 0;
    const host = createOpenKalsAgentHost(api);
    const executor = createOpenKalsStationExecutor({
      host: {
        ...host,
        create: async () => {
          creates++;
          assert.fail("A replacement writer must not be created");
        },
      },
      capabilities: loadProviderCapabilities(),
      health: createProviderHealthTracker({ cooldownMs: 1000 }),
      pool: ["claude/claude-haiku-4-5"],
      factoryId: "factory_mounted_opencode_fence",
      cwd: project,
      workspaceId: workspace.id,
      maxProviderAttempts: 1,
    });
    await assert.rejects(
      executor.run(
        {
          stationId: "station_implementation",
          skillId: "implementation",
          provider: "claude/claude-haiku-4-5",
          providerPin: "required",
          prompt: "Do not dispatch",
          goal: "No overlapping writer",
          outputSchema: { type: "object", properties: { ok: { type: "boolean" } } },
          commandId: "after-full-restart",
        },
        new AbortController().signal,
      ),
      (error) => {
        assert.ok(error instanceof StationExecutorError);
        assert.equal(error.code, "station_worker_cleanup_uncertain");
        assert.match(error.message, /^Station tool cleanup is unconfirmed/);
        receipt.factoryError = error.code;
        receipt.factoryMessage = error.message;
        return true;
      },
    );
    assert.equal(creates, 0);
    assert.equal(receipt.modelCalls, 0);
    receipt.replacementCreates = creates;
    receipt.agentId = agent.id;
    receipt.metadataFlag = true;
    receipt.archivedErrorCleared = true;
    receipt.savedModel = record.config.model;
    receipt.dedicatedAcquisitions = runtime.acquisitions.filter(
      (entry) => entry.kind === "dedicated",
    ).length;
    receipt.passed = true;
  } catch (error) {
    receipt.error = String(error);
    throw error;
  } finally {
    try {
      await api?.close();
      await daemon?.stop();
      await rm(root, { recursive: true, force: true });
      receipt.privateDaemonsStopped = true;
    } catch (error) {
      receipt.passed = false;
      receipt.cleanupError = String(error);
      cleanupFailure = error;
    } finally {
      if (priorHome === undefined) delete process.env.OPENKALS_HOME;
      else process.env.OPENKALS_HOME = priorHome;
      await writeFile(
        path.join(evidence, "mounted-opencode-station-fence.json"),
        JSON.stringify(receipt, null, 2) + "\n",
      );
    }
  }
  if (cleanupFailure) throw cleanupFailure;
  console.log(
    "Packaged OpenCode cleanup flag survives archive/restart; Factory creates no replacement; zero model calls.",
  );
}

if (process.argv[2] === "--worker") {
  await verifyStationFence(process.argv[3], process.argv[4], process.argv[5]);
} else {
  const app = process.argv[2];
  const evidence = process.argv[3];
  assert.ok(app && evidence && path.isAbsolute(app) && path.isAbsolute(evidence));
  await mkdir(evidence, { recursive: true });
  const fixture = path.join(evidence, "opencode-station-fixture.mjs");
  const factory = path.join(app, "Contents/Resources/plugins/software-factory");
  const repo = fileURLToPath(new URL("../../../", import.meta.url));
  const harness = path.join(
    repo,
    "packages/server/src/server/agent/providers/opencode/test-utils/test-opencode-harness.ts",
  );
  const imports = [
    `export { TestOpenCodeHarness, TestOpenCodeClient } from ${JSON.stringify(harness)};`,
    `export { createOpenKalsAgentHost } from ${JSON.stringify(path.join(factory, "src/execution/openkals-agent-host.server.ts"))};`,
    `export { createOpenKalsStationExecutor, StationExecutorError } from ${JSON.stringify(path.join(factory, "src/execution/openkals-station.server.ts"))};`,
    `export { loadProviderCapabilities } from ${JSON.stringify(path.join(factory, "src/harness/provider-capabilities.server.ts"))};`,
    `export { createProviderHealthTracker } from ${JSON.stringify(path.join(factory, "src/harness/provider-health.server.ts"))};`,
  ].join("\n");
  await build({
    stdin: { contents: imports, resolveDir: repo, loader: "ts" },
    outfile: fixture,
    bundle: true,
    platform: "node",
    format: "esm",
    nodePaths: [path.join(repo, "node_modules")],
    banner: {
      js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
    },
    logLevel: "silent",
  });
  const result = spawnSync(
    path.join(app, "Contents/MacOS/open-Factory"),
    [fileURLToPath(import.meta.url), "--worker", app, evidence, fixture],
    {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", OPENKALS_SMOKE_SKIP_OS_PROTOCOL: "1" },
      stdio: "inherit",
      timeout: 120_000,
    },
  );
  if (result.error) throw result.error;
  assert.equal(result.status, 0, "Packaged OpenCode station cleanup proof failed");
}
