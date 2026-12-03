// Run against an absolute, read-only-mounted app path. No agents or model calls.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

async function verifyLedger(modulePath, evidence) {
  const moduleUrl = pathToFileURL(modulePath);
  const { createManagedProcessRegistry, createSystemManagedProcessTable, createPidTarget } =
    await import(moduleUrl.href);
  const { terminateWithTreeKill } = await import(new URL("../../utils/tree-kill.js", moduleUrl));
  const home = await mkdtemp(path.join(tmpdir(), "openkals-mounted-helper-ledger-"));
  const logger = {
    child() {
      return this;
    },
    warn() {},
  };
  const table = createSystemManagedProcessTable();
  const receipt = {
    passed: false,
    runtime: { execPath: process.execPath, electron: process.versions.electron },
    bundledModule: modulePath,
    modelCalls: 0,
    home,
    scope:
      "Durable stale-helper ownership after an incomplete stop; not automatic orphan recovery or a completed Factory run.",
  };
  let owner;
  let childPid;
  let childIdentity;
  let cleanupError;
  try {
    const ownerScript = path.join(home, "owner.cjs");
    await writeFile(
      ownerScript,
      `
      const { spawn } = require('node:child_process');
      const child = spawn(process.execPath, ['-e',
        'setTimeout(() => process.exit(0), 20000); setInterval(() => {}, 1000)'], {
        detached: process.platform !== 'win32', stdio: 'ignore'
      });
      process.send(child.pid);
      setTimeout(() => process.exit(0), 30000);
    `,
    );
    owner = spawn(process.execPath, [ownerScript], {
      cwd: home,
      env: process.env,
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    const [message] = await once(owner, "message", { signal: AbortSignal.timeout(5_000) });
    assert.ok(Number.isInteger(message) && message > 0);
    childPid = message;
    childIdentity = await table.inspect(childPid);
    assert.equal(childIdentity.status, "alive");
    let recordedBeforeSignal;
    const registry = createManagedProcessRegistry({
      openkalsHome: home,
      processTable: table,
      logger,
      terminateProcess: async () => {
        recordedBeforeSignal = await registry.list();
        const exited = once(owner, "exit");
        owner.kill("SIGKILL");
        await exited;
        return "kill-timeout";
      },
    });
    const record = await registry.record({
      owner: { provider: "packaged-ledger-test", kind: "owned-native-helper" },
      pid: owner.pid,
      command: process.execPath,
      args: [ownerScript],
    });
    const first = await registry.reapStale();
    assert.equal(first.removed, 0);
    assert.equal(first.terminated, 0);
    assert.equal(first.errors.length, 1);
    assert.deepEqual(recordedBeforeSignal, [{ ...record, cleanup: { status: "unconfirmed" } }]);
    assert.deepEqual(await table.inspect(owner.pid), { status: "not-found" });
    assert.deepEqual(await table.inspect(childPid), childIdentity);

    const restarted = createManagedProcessRegistry({
      openkalsHome: home,
      processTable: table,
      logger,
      terminateProcess: async () => {
        assert.fail("A missing owner must never signal a PID");
      },
    });
    const second = await restarted.reapStale();
    assert.equal(second.dead, 1);
    assert.equal(second.removed, 0);
    assert.equal(second.terminated, 0);
    assert.equal(second.errors.length, 1);
    assert.deepEqual(await restarted.list(), [{ ...record, cleanup: { status: "unconfirmed" } }]);
    assert.deepEqual(await table.inspect(childPid), childIdentity);
    receipt.nativeOrphan = { ownerPid: owner.pid, childPid, first, afterRestart: second };

    const failure = Object.assign(new Error("inspection denied"), {
      code: 1,
      stdout: "",
      stderr: "operation not permitted",
    });
    const denied = createSystemManagedProcessTable({
      platform: "darwin",
      commandRunner: {
        async exec() {
          throw failure;
        },
      },
    });
    assert.deepEqual(await denied.inspect(owner.pid), { status: "error", error: failure });
    receipt.inspectionFailurePreserved = true;
    receipt.passed = true;
  } finally {
    try {
      if (owner && owner.exitCode === null && owner.signalCode === null) {
        const stopped = await terminateWithTreeKill(owner, {
          gracefulTimeoutMs: 1_000,
          forceTimeoutMs: 1_000,
        });
        assert.notEqual(stopped, "kill-timeout");
      }
      if (childPid && (await table.inspect(childPid)).status !== "not-found") {
        assert.deepEqual(await table.inspect(childPid), childIdentity);
        const stopped = await terminateWithTreeKill(createPidTarget(childPid), {
          gracefulTimeoutMs: 1_000,
          forceTimeoutMs: 1_000,
        });
        assert.ok(stopped === "terminated" || stopped === "killed");
      }
      receipt.testOwnedProcessesStopped = true;
      await rm(home, { recursive: true, force: true });
    } catch (error) {
      receipt.passed = false;
      receipt.cleanupError = String(error);
      cleanupError = error;
    } finally {
      await writeFile(
        path.join(evidence, "mounted-managed-processes.json"),
        JSON.stringify(receipt, null, 2) + "\n",
      );
    }
  }
  if (cleanupError) throw cleanupError;
  console.log(
    "Mounted helper ledger: interrupted cleanup and restart ownership passed; no model calls.",
  );
}

if (process.argv[2] === "--worker") {
  await verifyLedger(process.argv[3], process.argv[4]);
} else {
  const app = process.argv[2];
  const evidence = process.argv[3];
  assert.ok(
    app && evidence && path.isAbsolute(app) && path.isAbsolute(evidence),
    "Pass an absolute mounted app path and evidence directory",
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
  assert.equal(result.status, 0, "Mounted helper-ledger proof failed");
}
