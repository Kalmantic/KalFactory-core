// Private-daemon restart proof. Providers are local shims, with no model calls.
// npx tsx packages/desktop/e2e/factory-checkpoint-restart.mjs <new-evidence-dir> [--next-day] [--user-paused] [--app /mounted/App.app]
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import {
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
  copyFile,
  cp,
  rm,
  stat,
  realpath,
  utimes,
} from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as pause } from "node:timers/promises";
import { createRequire } from "node:module";
import { DaemonClient } from "../../client/src/daemon-client.ts";
import { createopenKalsApi } from "../../client/src/index.ts";
// The Expo test helpers are CommonJS; tsx registers their TypeScript require hook.
const require = createRequire(import.meta.url);
const {
  startIsolatedHostDaemon,
} = require("../../app/e2e/support/helpers/isolated-host-daemon.ts");
const { createNodeWebSocketFactory } = require("../../app/e2e/support/helpers/node-ws-factory.ts");
const exec = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const repository = path.resolve(here, "../../..");
const appFlag = process.argv.indexOf("--app");
const packagedApp = appFlag === -1 ? null : process.argv[appFlag + 1];
let packaged = null;
if (appFlag !== -1) {
  assert.ok(
    packagedApp && path.isAbsolute(packagedApp),
    "--app needs an absolute mounted app path",
  );
  const plist = path.join(packagedApp, "Contents/Info.plist");
  const value = (key) =>
    execFileSync("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, plist], {
      encoding: "utf8",
    }).trim();
  const name = value("CFBundleExecutable");
  const helper = path.join(
    packagedApp,
    "Contents/Frameworks",
    `${name} Helper.app/Contents/MacOS/${name} Helper`,
  );
  await stat(helper);
  if (!process.versions.electron) {
    const child = spawn(
      helper,
      [
        "--import",
        import.meta.resolve("tsx"),
        fileURLToPath(import.meta.url),
        ...process.argv.slice(2),
      ],
      {
        cwd: repository,
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: "1",
          OPENKALS_CHECKPOINT_FIXTURE_NODE: process.execPath,
        },
        stdio: "inherit",
      },
    );
    const [code] = await once(child, "exit");
    process.exit(code ?? 1);
  }
  assert.equal(await realpath(process.execPath), await realpath(helper));
  const mountPlist = execFileSync("/usr/sbin/diskutil", [
    "info",
    "-plist",
    path.dirname(packagedApp),
  ]);
  const mount = JSON.parse(
    execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", "-"], {
      input: mountPlist,
      encoding: "utf8",
    }),
  );
  assert.equal(mount.BusProtocol, "Disk Image", "Packaged proof requires a mounted DMG");
  assert.equal(mount.WritableVolume, false, "Packaged proof requires a read-only volume");
  assert.equal(mount.WritableMedia, false, "Packaged proof requires a read-only image");
  const resources = path.join(packagedApp, "Contents/Resources");
  const modules = path.join(resources, "app.asar/node_modules");
  packaged = {
    app: packagedApp,
    version: value("CFBundleShortVersionString"),
    build: value("CFBundleVersion"),
    helper,
    electron: process.versions.electron,
    node: process.versions.node,
    mountPoint: mount.MountPoint,
    readOnly: true,
    factory: path.join(resources, "plugins/software-factory"),
    cli: path.join(modules, "@openkals/cli/dist/medic"),
    server: path.join(modules, "@openkals/server"),
    runner: path.join(resources, "app.asar.unpacked/dist/daemon/node-entrypoint-runner.js"),
  };
  const serverVersion = require(path.join(packaged.server, "package.json")).version;
  assert.equal(serverVersion, packaged.version);
  packaged.factoryRuntimeSha256 = createHash("sha256")
    .update(await readFile(path.join(packaged.factory, "src/factory-runtime.server.ts")))
    .digest("hex");
}
const { createMedic } = packaged
  ? await import(pathToFileURL(path.join(packaged.cli, "medic.js")).href)
  : await import("../../cli/src/medic/medic.ts");
const { createDaemonPorts } = packaged
  ? await import(pathToFileURL(path.join(packaged.cli, "ports.js")).href)
  : await import("../../cli/src/medic/ports.ts");
const factoryCheckout = path.resolve(
  process.env.OPENKALS_FACTORY_PLUGIN_SOURCE ??
    path.join(repository, "../Software-Factory-Plugins"),
);
const { createFactoryRuntime } = await import(
  pathToFileURL(path.join(factoryCheckout, "src/factory-runtime.server.ts")).href
);
const { APP_MAKER_CHECKER_TEMPLATE } = await import(
  pathToFileURL(path.join(factoryCheckout, "src/templates/catalog.shared.ts")).href
);
const { writePendingFactoryTemplate } = await import(
  pathToFileURL(path.join(factoryCheckout, "src/templates/snapshot.server.ts")).href
);
const { pinApprovedIntent, intentContractDigest } = await import(
  pathToFileURL(path.join(factoryCheckout, "src/execution/approved-intent.server.ts")).href
);
const { loadNativeCheckpoint, persistNativeCheckpointSync } = await import(
  pathToFileURL(path.join(factoryCheckout, "src/engine/native-checkpoint-io.server.ts")).href
);
const { factoryRoot, resolveGitCommonDir } = await import(
  pathToFileURL(path.join(factoryCheckout, "src/recovery/git-common-dir.server.ts")).href
);
const pauseByUser = process.argv.includes("--user-paused");
const nextDay = process.argv.includes("--next-day");
const evidence = path.resolve(
  process.argv[2] ??
    path.join(
      repository,
      ".dev",
      `factory-checkpoint-${pauseByUser ? "user-paused" : "resumed"}-${Date.now()}`,
    ),
);
await mkdir(path.dirname(evidence), { recursive: true });
await mkdir(evidence);
const root = await mkdtemp(path.join(tmpdir(), "openkals-checkpoint-process-"));
const home = path.join(root, "home"),
  cwd = path.join(root, "project");
await mkdir(home);
await mkdir(cwd);
await writeFile(path.join(root, "fixture-owned"), "private fixture\n");
const previousHome = process.env.OPENKALS_HOME;
process.env.OPENKALS_HOME = home;
process.env.E2E_METRO_PORT = "1";
const maker = "agy/fixture-cheap",
  checker = "cursor/fixture-cheap";
const shim = path.join(here, "factory-checkpoint-provider.fixture.cjs");
// Providers normally run external vendor CLIs. Keep these shims on plain Node too;
// provider environments intentionally strip Electron's RunAsNode flag.
const fixtureNode = process.env.OPENKALS_CHECKPOINT_FIXTURE_NODE ?? process.execPath;
const providers = Object.fromEntries(
  ["claude", "codex", "opencode", "pi", "copilot", "omp", "factory-goose"].map((id) => [
    id,
    { enabled: false },
  ]),
);
Object.assign(providers, {
  agy: {
    enabled: true,
    command: [fixtureNode, shim],
    env: { RESTART_FIXTURE_ROOT: root },
    models: [{ id: "fixture-cheap", label: "Local zero-model fixture", isDefault: true }],
  },
  cursor: {
    enabled: true,
    extends: "acp",
    label: "Local zero-model fixture",
    command: [fixtureNode, shim, "--acp"],
    env: { RESTART_FIXTURE_ROOT: root },
    models: [{ id: "fixture-cheap", label: "Local zero-model fixture", isDefault: true }],
  },
});
await writeFile(
  path.join(home, "config.json"),
  JSON.stringify({
    version: 1,
    agents: { providers },
    pluginsEnabled: true,
    plugins: {
      "software-factory": {
        source: "directory",
        path: packaged?.factory ?? factoryCheckout,
        enabled: true,
      },
    },
    daemon: { relay: { enabled: false }, mcp: { enabled: false } },
  }) + "\n",
);
const receipt = {
  passed: false,
  modelCalls: 0,
  scope:
    "Real private supervisor/daemon and installed unmodified Factory plugin. Provider executables are deterministic local shims; Medic uses its normal rules with a virtual clock and checkpoint file time; the reviewed prepared-run fixture is seeded through the source runtime. Medic uses its production WebSocket ports from outside the daemon.",
  productionDaemon6767Touched: false,
  githubCiUsed: false,
  fullLocalSuiteRun: false,
  runtimeKind: packaged ? "packaged" : "source",
  packaged,
  initializerFactoryCheckout: factoryCheckout,
  fixtureNode,
};
let daemon, client, ports;
async function until(label, read, ms = 45e3) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await read();
    if (last) return last;
    await pause(150);
  }
  throw Error("Timed out: " + label);
}
const rpc = async (name, input) => {
  const r = await client.invokePluginRpc("software-factory", name, input);
  if (r.ok === false) throw Error(name + ": " + r.code + " " + r.message);
  return r;
};
async function connect() {
  client = new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    appVersion:
      packaged?.version ??
      JSON.parse(await readFile(path.join(repository, "package.json"), "utf8")).version,
    clientId: "factory-checkpoint-private-process",
    clientType: "cli",
    webSocketFactory: createNodeWebSocketFactory(),
  });
  await client.connect();
  await client.fetchAgents();
  await until("Factory plugin ready", async () => {
    const plugins = await client.listPlugins();
    return plugins.some((x) => x.id === "software-factory" && x.status === "running");
  });
}
try {
  await exec("git", ["init"], { cwd });
  await writeFile(path.join(cwd, "README.md"), "# Restart fixture\n");
  await exec("git", ["add", "."], { cwd });
  await exec(
    "git",
    [
      "-c",
      "user.name=Factory fixture",
      "-c",
      "user.email=fixture@local",
      "commit",
      "-m",
      "fixture init",
    ],
    { cwd },
  );
  let launch;
  if (packaged) {
    const { createNodeEntrypointInvocation } = require(
      path.join(
        packaged.app,
        "Contents/Resources/app.asar/dist/daemon/node-entrypoint-launcher.js",
      ),
    );
    const invocation = createNodeEntrypointInvocation({
      execPath: packaged.helper,
      isPackaged: true,
      packagedRunnerPath: packaged.runner,
      entrypoint: {
        entryPath: path.join(packaged.server, "dist/scripts/supervisor-entrypoint.js"),
        execArgv: [],
      },
      argvMode: "node-script",
      args: [],
      baseEnv: { ...process.env, NODE_ENV: "production" },
    });
    launch = {
      ...invocation,
      cwd: home,
      env: { ...invocation.env, NODE_OPTIONS: undefined, NODE_PATH: undefined },
    };
    receipt.packagedLaunch = { command: invocation.command, args: invocation.args };
  }
  daemon = await startIsolatedHostDaemon("srv_checkpoint_process_proof", {
    openkalsHome: home,
    preserveHome: true,
    ...(launch ? { launch } : {}),
  });
  assert.notEqual(daemon.port, 6767);
  receipt.port = daemon.port;
  receipt.beforeSupervisorPid = daemon.getPid();
  await connect();
  const api = createopenKalsApi(client);
  const workspace = await api.workspaces.create({
    source: { kind: "directory", path: cwd },
    title: "Private checkpoint restart proof",
  });
  const ids = ["frontend", "backend", "maker", "checker"];
  const [baseMaker, baseChecker] = APP_MAKER_CHECKER_TEMPLATE.stations;
  const template = {
    ...APP_MAKER_CHECKER_TEMPLATE,
    id: "process-restart-fixture.v1",
    revision: 1,
    name: "Private process restart fixture",
    origin: { kind: "user", basedOn: APP_MAKER_CHECKER_TEMPLATE.id },
    stations: ids.map((id) => ({
      ...(id === "checker" ? baseChecker : baseMaker),
      id,
      name: id,
      instructions: `FIXTURE_STATION: ${id}
${(id === "checker" ? baseChecker : baseMaker).instructions}`,
      modelChoice: { mode: "require", binding: id === "checker" ? checker : maker },
    })),
    dependencies: ids.slice(1).map((to, index) => ({ from: ids[index], to, condition: "success" })),
    layout: Object.fromEntries(ids.map((id, column) => [id, { column, order: 0 }])),
  };
  await writePendingFactoryTemplate(cwd, template);
  const setup = createFactoryRuntime({
    openkals: api,
    bindings: [
      { provider: maker, independenceClass: "google-antigravity", healthy: true },
      { provider: checker, independenceClass: "cursor-agent", healthy: true },
    ],
    skipLiveModes: true,
  });
  const goal = "Build a tested focus-list app";
  const prepared = await setup.start({
    cwd,
    workspaceId: workspace.id,
    goal,
    packId: "app-maker-checker.v1",
    providerPool: [maker, checker],
    defaultMakerProvider: maker,
    defaultCheckerProvider: checker,
  });
  const at = { cwd, workspaceId: workspace.id, factoryId: prepared.factoryId };
  receipt.run = at;
  const intent = {
    revision: 1,
    originalGoal: goal,
    outcomes: [
      {
        id: "working_app",
        statement: "The app starts and serves its primary page.",
        observableEvidence: "A successful local browser check and runnable receipt.",
      },
    ],
  };
  await pinApprovedIntent({
    cwd,
    factoryId: prepared.factoryId,
    intent,
    digest: intentContractDigest(intent),
  });
  await setup.shutdown();
  receipt.accepted = (
    await rpc("factory.command", {
      ...at,
      command: {
        id: "fixture_approved_start",
        kind: "accept_plan",
        expectedRevision: prepared.revision,
      },
    })
  ).snapshot;
  const checkpointPath = factoryRoot(await resolveGitCommonDir(cwd), prepared.factoryId);
  await until("Backend held after frontend completed", async () => {
    const c = await loadNativeCheckpoint(checkpointPath);
    return c?.tasks.find((x) => x.id === "station_frontend")?.status === "completed" &&
      c?.tasks.find((x) => x.id === "station_backend")?.status === "started"
      ? c
      : null;
  });
  receipt.before = (await rpc("factory.snapshot", at)).snapshot;
  receipt.beforeCheckpoint = await loadNativeCheckpoint(checkpointPath);
  const workerPid = await until("Backend provider process is held", async () => {
    try {
      return Number(await readFile(path.join(root, "held-once"), "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  });
  assert.ok(workerPid > 1);
  receipt.interruptedProviderPid = workerPid;
  if (pauseByUser) {
    const facts = await rpc("factory.station.controls.get", at);
    const control = facts.controls.find((x) => x.stationId === "station_backend");
    assert.ok(control);
    await rpc("factory.station.control", {
      ...at,
      command: {
        id: "fixture_user_pause",
        kind: "pause",
        stationId: control.stationId,
        expectedGeneration: control.generation,
        expectedActivityRevision: facts.snapshot.activityRevision ?? 0,
      },
    });
    await until("User pause settles", async () => {
      const c = await rpc("factory.station.controls.get", at);
      return c.controls.find((x) => x.stationId === "station_backend")?.controlState === "paused";
    });
    receipt.before = (await rpc("factory.snapshot", at)).snapshot;
    receipt.beforeCheckpoint = await loadNativeCheckpoint(checkpointPath);
  }
  receipt.pauseByUser = pauseByUser;
  await client.close();
  client = void 0;
  await daemon.restart(
    nextDay
      ? async () => {
          // The old process has exited; never edit a checkpoint under a live engine.
          const checkpoint = await loadNativeCheckpoint(checkpointPath);
          assert.ok(checkpoint);
          const yesterday = Date.now() - 2 * 86400000;
          delete checkpoint.assembly.executionPolicyVersion;
          Object.assign(checkpoint.assembly.limits, {
            stationTimeoutMinutes: 45,
            maxWallTimeMinutes: 180,
            maxGenerationsPerRole: 5,
          });
          checkpoint.recoveryDeadline = { kind: "recorded", at: yesterday };
          for (const task of checkpoint.tasks)
            task.recoveryDeadline = { kind: "recorded", at: yesterday };
          persistNativeCheckpointSync(checkpointPath, checkpoint);
          await utimes(
            path.join(checkpointPath, "engine-checkpoint.json"),
            yesterday / 1000,
            yesterday / 1000,
          );
          receipt.nextDay = true;
          receipt.beforeCheckpoint = checkpoint;
          receipt.agedCheckpointMtimeMs = (
            await stat(path.join(checkpointPath, "engine-checkpoint.json"))
          ).mtimeMs;
        }
      : undefined,
  );
  receipt.afterSupervisorPid = daemon.getPid();
  assert.notEqual(receipt.beforeSupervisorPid, receipt.afterSupervisorPid);
  await connect();
  receipt.after = (await rpc("factory.snapshot", at)).snapshot;
  receipt.afterCheckpoint = await loadNativeCheckpoint(checkpointPath);
  try {
    process.kill(workerPid, 0);
    throw Error("Interrupted provider process remains alive");
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
  let clock = Date.now();
  const ledger = [],
    asks = [];
  ports = createDaemonPorts({ host: `127.0.0.1:${daemon.port}` });
  receipt.medicRuns = await ports.listRuns();
  if (nextDay) {
    assert.equal(
      receipt.medicRuns.find((x) => x.factoryId === at.factoryId)?.runUntilComplete,
      true,
    );
    assert.ok(Date.now() - receipt.agedCheckpointMtimeMs >= 86400000);
  }
  receipt.medicInitialHealth = await ports.health(at);
  const medic = createMedic({
    lastWorkedAt: async () => {
      try {
        return (await stat(path.join(checkpointPath, "engine-checkpoint.json"))).mtimeMs;
      } catch {
        return null;
      }
    },
    ports,
    now: () => clock,
    pid: process.pid,
    sleep: async () => {},
    notify: (ask) => asks.push(ask),
    store: {
      readConfig: async () => ({
        enabled: true,
        leaveAlone: [],
        model: "auto",
        healAfterSeconds: 30,
      }),
      append: async (entry) => {
        ledger.push(entry);
      },
      writeState: async () => {},
      writeHeartbeat: async () => {},
    },
  });
  const final = await until(
    "Medic restores and completes checkpoint",
    async () => {
      await medic.check();
      const s = (await rpc("factory.snapshot", at)).snapshot;
      receipt.lastSnapshot = s;
      if (s.engineAttached === false) clock += 8 * 6e4;
      if (pauseByUser) {
        const c = await rpc("factory.station.controls.get", at);
        const backend = c.controls.find((x) => x.stationId === "station_backend");
        if (
          s.engineAttached === true &&
          backend?.controlState === "paused" &&
          backend?.pausedBy === "you"
        ) {
          receipt.finalControls = c;
          return s;
        }
      } else if (s.status === "verified") return s;
      if (["failed", "needs_attention", "provider_waiting"].includes(s.status)) {
        receipt.ledger = ledger;
        receipt.asks = asks;
        throw Error(
          "Run stopped: " + s.status + " " + s.error + " " + JSON.stringify(s.pendingDecision),
        );
      }
      return null;
    },
    15e4,
  );
  receipt.final = final;
  receipt.finalCheckpoint = await loadNativeCheckpoint(checkpointPath);
  if (nextDay) {
    assert.deepEqual(
      receipt.finalCheckpoint.tasks.find((x) => x.id === "station_frontend"),
      receipt.beforeCheckpoint.tasks.find((x) => x.id === "station_frontend"),
      "Completed Maker record must survive unchanged",
    );
    assert.equal(receipt.finalCheckpoint.recoveryDeadline.kind, "unbounded");
  }
  receipt.ledger = ledger;
  receipt.asks = asks;
  const turns = (await readFile(path.join(root, "turns.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((x) => JSON.parse(x));
  receipt.turns = turns;
  assert.deepEqual(
    turns.map((turn) => turn.station),
    pauseByUser
      ? ["frontend", "backend"]
      : ["frontend", "backend", "backend", "maker", "checker", "checker"],
  );
  assert.deepEqual(
    receipt.finalCheckpoint.tasks.map((task) => [task.id, task.status]),
    pauseByUser
      ? [
          ["station_frontend", "completed"],
          ["station_backend", "waiting"],
          ["station_maker", "queued"],
          ["station_checker", "queued"],
        ]
      : ["frontend", "backend", "maker", "checker"].map((id) => [`station_${id}`, "completed"]),
  );
  assert.ok(
    receipt.finalCheckpoint.tasks.every(
      (x) =>
        (pauseByUser || x.status === "completed") &&
        x.providerPin === "required" &&
        x.provider === (x.id === "station_checker" ? checker : maker),
    ),
  );
  if (pauseByUser) {
    assert.equal(turns.length, 2);
    const backend = receipt.finalCheckpoint.tasks.find((x) => x.id === "station_backend");
    assert.equal(backend.controlState, "paused");
    assert.equal(backend.pausedBy, "you");
  }
  assert.equal(asks.filter((x) => x.kind === "ask" && x.factoryId === at.factoryId).length, 0);
  assert.equal(ledger.filter((x) => x.kind === "heal").length, 1);
  assert.ok(
    ledger.some((x) => x.kind === "heal" && x.action === "resume"),
    "Medic must perform only engine reattachment through production ports",
  );
  receipt.passed = true;
  console.log(
    JSON.stringify({
      passed: true,
      evidence,
      beforePid: receipt.beforeSupervisorPid,
      afterPid: receipt.afterSupervisorPid,
      status: final.status,
      turns: turns.map((x) => x.station),
      modelCalls: 0,
    }),
  );
} catch (error) {
  receipt.error = error instanceof Error ? error.stack : String(error);
  throw error;
} finally {
  await ports?.close().catch(() => {});
  await client?.close().catch(() => {});
  await daemon?.close().catch((error) => {
    receipt.cleanupError = String(error);
  });
  await copyFile(path.join(home, "daemon.log"), path.join(evidence, "daemon.log")).catch(() => {});
  await copyFile(path.join(root, "turns.jsonl"), path.join(evidence, "turns.jsonl")).catch(
    () => {},
  );
  receipt.retainedEvidence = [];
  for (const [source, name] of [
    [cwd, "project"],
    [path.join(home, "factory-host-evidence"), "host-browser"],
  ]) {
    if (!(await stat(source).catch(() => null))) continue;
    await cp(source, path.join(evidence, name), { recursive: true }).then(
      () => receipt.retainedEvidence.push(name),
      (error) => {
        receipt.evidenceError = String(error);
      },
    );
  }
  if (receipt.final?.status === "verified" && !receipt.retainedEvidence.includes("host-browser")) {
    receipt.evidenceError ??= "The verified host browser evidence was not retained.";
  }
  if (previousHome === void 0) delete process.env.OPENKALS_HOME;
  else process.env.OPENKALS_HOME = previousHome;
  await rm(root, { recursive: true, force: true }).catch((error) => {
    receipt.cleanupError = String(error);
  });
  receipt.fixtureDirectoryRemoved = !(await stat(root).catch(() => null));
  if (receipt.cleanupError || receipt.evidenceError) receipt.passed = false;
  await writeFile(path.join(evidence, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n");
}
if (receipt.cleanupError) throw new Error(receipt.cleanupError);
if (receipt.evidenceError) throw new Error(receipt.evidenceError);
