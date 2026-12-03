// Exact packaged OpenCode controller, real file-backed ledger and owned native
// processes. Only startup/event/termination responses are controlled. No models.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

async function verifyCleanup(modulePath, evidence) {
  const url = pathToFileURL(modulePath);
  const { createManagedProcessRegistry, createSystemManagedProcessTable, createPidTarget } =
    await import(url.href);
  const { OpenCodeServerManager } = await import(
    new URL("../agent/providers/opencode/server-manager.js", url)
  );
  const { terminateWithTreeKill } = await import(new URL("../../utils/tree-kill.js", url));
  const home = await mkdtemp(path.join(tmpdir(), "openkals-mounted-opencode-close-"));
  const table = createSystemManagedProcessTable();
  const logger = {
    child() {
      return this;
    },
    warn() {},
    error() {},
  };
  const receipt = {
    passed: false,
    runtime: { execPath: process.execPath, electron: process.versions.electron },
    bundledModule: modulePath,
    modelCalls: 0,
    home,
    scope:
      "Controlled OpenCode helper shutdown reports uncertainty and retains ownership through root exit and registry reload. No automatic orphan recovery or real OpenCode model/session claim.",
  };
  let owner;
  let childReady;
  let childPid;
  let childIdentity;
  let recordedBeforeSignal;
  let cleanupError;
  const registryOptions = {
    openkalsHome: home,
    processTable: table,
    logger,
    terminateProcess: async () => {
      assert.fail("The missing parent must never be signaled by the reaper");
    },
  };
  const registry = createManagedProcessRegistry(registryOptions);
  try {
    const ownerScript = path.join(home, "owned-helper.cjs");
    await writeFile(
      ownerScript,
      `
      const { spawn } = require('node:child_process');
      const child = spawn(process.execPath, ['-e',
        'setTimeout(() => process.exit(0), 20000); setInterval(() => {}, 1000)'], {
        detached: process.platform !== 'win32', stdio: 'ignore'
      });
      process.send(child.pid);
      console.log('listening on controlled native fixture');
      setTimeout(() => process.exit(0), 30000);
    `,
    );
    const manager = new OpenCodeServerManager({
      logger,
      managedProcesses: registry,
      portAllocator: async () => 0,
      resolveCommandPrefix: async () => ({ command: process.execPath, args: [ownerScript] }),
      resolveHomeDir: () => home,
      spawnServerProcess(command, args, options) {
        owner = spawn(command, args, {
          cwd: options.cwd,
          env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
          stdio: ["ignore", "pipe", "pipe", "ipc"],
        });
        childReady = once(owner, "message", { signal: AbortSignal.timeout(5_000) });
        return owner;
      },
      createEventSource: () => ({
        async ready() {},
        subscribe() {
          return () => {};
        },
        async close() {},
      }),
      terminateProcess: async () => {
        recordedBeforeSignal = await registry.list();
        const exited = once(owner, "exit");
        owner.kill("SIGKILL");
        await exited;
        return "kill-timeout";
      },
    });
    await manager.acquireCurrent();
    const [message] = await childReady;
    assert.ok(Number.isInteger(message) && message > 0);
    childPid = message;
    childIdentity = await table.inspect(childPid);
    assert.equal(childIdentity.status, "alive");
    receipt.nativeProcesses = { ownerPid: owner.pid, childPid };
    let shutdownError;
    try {
      await manager.shutdown();
    } catch (error) {
      shutdownError = error;
    }
    receipt.shutdown = { reportedSuccess: !shutdownError, error: shutdownError?.message ?? null };
    assert.match(
      shutdownError?.message ?? "shutdown falsely reported success",
      /OpenCode helper process-tree cleanup is unconfirmed/,
    );
    assert.equal(recordedBeforeSignal.length, 1);
    assert.equal(recordedBeforeSignal[0].cleanup?.status, "unconfirmed");
    assert.deepEqual(await registry.list(), recordedBeforeSignal);
    assert.deepEqual(await table.inspect(owner.pid), { status: "not-found" });
    assert.deepEqual(await table.inspect(childPid), childIdentity);
    const restartedRegistry = createManagedProcessRegistry(registryOptions);
    const afterRestart = await restartedRegistry.reapStale();
    assert.equal(afterRestart.dead, 1);
    assert.equal(afterRestart.removed, 0);
    assert.equal(afterRestart.terminated, 0);
    assert.deepEqual(await restartedRegistry.list(), recordedBeforeSignal);
    receipt.afterRestart = afterRestart;
    receipt.passed = true;
  } finally {
    try {
      if (owner && owner.exitCode === null && owner.signalCode === null) {
        assert.notEqual(
          await terminateWithTreeKill(owner, { gracefulTimeoutMs: 1_000, forceTimeoutMs: 1_000 }),
          "kill-timeout",
        );
      }
      if (childPid && (await table.inspect(childPid)).status !== "not-found") {
        assert.deepEqual(await table.inspect(childPid), childIdentity);
        const result = await terminateWithTreeKill(createPidTarget(childPid), {
          gracefulTimeoutMs: 1_000,
          forceTimeoutMs: 1_000,
        });
        assert.ok(result === "terminated" || result === "killed");
      }
      receipt.testOwnedProcessesStopped = true;
      await rm(home, { recursive: true, force: true });
    } catch (error) {
      cleanupError = error;
      receipt.passed = false;
      receipt.cleanupError = String(error);
    } finally {
      await writeFile(
        path.join(evidence, "mounted-opencode-cleanup.json"),
        JSON.stringify(receipt, null, 2) + "\n",
      );
    }
  }
  if (cleanupError) throw cleanupError;
  console.log("Mounted OpenCode controller: unconfirmed stop retains ownership; no model calls.");
}

if (process.argv[2] === "--worker") {
  await verifyCleanup(process.argv[3], process.argv[4]);
} else {
  const app = process.argv[2];
  const evidence = process.argv[3];
  assert.ok(
    app && evidence && path.isAbsolute(app) && path.isAbsolute(evidence),
    "Pass absolute app and evidence paths",
  );
  await mkdir(evidence, { recursive: true });
  const modulePath = path.join(
    app,
    "Contents/Resources/app.asar/node_modules/@openkals/server/dist/server/server/managed-processes/managed-processes.js",
  );
  const result = spawnSync(
    path.join(app, "Contents/MacOS/open-Factory"),
    [fileURLToPath(import.meta.url), "--worker", modulePath, evidence],
    {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", OPENKALS_SMOKE_SKIP_OS_PROTOCOL: "1" },
      stdio: "inherit",
      timeout: 60_000,
    },
  );
  if (result.error) throw result.error;
  assert.equal(result.status, 0, "Packaged OpenCode cleanup proof failed");
}
