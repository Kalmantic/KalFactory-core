#!/usr/bin/env npx tsx

/**
 * Regression: `openkals daemon stop --home B` must never shut down a daemon that another home
 * runs, even when B points at its address. The CLI suite once stopped the desktop daemon on
 * 6767 this way: a test home that did not record its listen address resolved to the default.
 *
 * (The original stale-pid regression this file is modeled on: `openkals daemon stop` must stop a reachable daemon even when the
 * local pid file points at a dead supervisor owner.
 */

import assert from "node:assert";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "zx";
import { getAvailablePort } from "./helpers/network.ts";

$.verbose = false;

const pollIntervalMs = 100;
const testEnv = {
  OPENKALS_LOCAL_SPEECH_AUTO_DOWNLOAD: process.env.OPENKALS_LOCAL_SPEECH_AUTO_DOWNLOAD ?? "0",
  OPENKALS_DICTATION_ENABLED: process.env.OPENKALS_DICTATION_ENABLED ?? "0",
  OPENKALS_VOICE_MODE_ENABLED: process.env.OPENKALS_VOICE_MODE_ENABLED ?? "0",
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isProcessRunning(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }

  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(
  check: () => Promise<boolean> | boolean,
  timeoutMs: number,
  message: string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  async function poll(): Promise<void> {
    if (await check()) return;
    if (Date.now() >= deadline) throw new Error(message);
    await sleep(pollIntervalMs);
    return poll();
  }

  return poll();
}

interface DaemonStatus {
  localDaemon: string | null;
  connectedDaemon: string | null;
  pid: number | null;
}

async function readDaemonStatus(openkalsHome: string): Promise<DaemonStatus> {
  const result =
    await $`OPENKALS_HOME=${openkalsHome} OPENKALS_LOCAL_SPEECH_AUTO_DOWNLOAD=${testEnv.OPENKALS_LOCAL_SPEECH_AUTO_DOWNLOAD} OPENKALS_DICTATION_ENABLED=${testEnv.OPENKALS_DICTATION_ENABLED} OPENKALS_VOICE_MODE_ENABLED=${testEnv.OPENKALS_VOICE_MODE_ENABLED} npx openkals daemon status --home ${openkalsHome} --json`.nothrow();
  if (result.exitCode !== 0) {
    return { localDaemon: null, connectedDaemon: null, pid: null };
  }

  try {
    const parsed = JSON.parse(result.stdout) as {
      localDaemon?: unknown;
      connectedDaemon?: unknown;
      pid?: unknown;
    };
    return {
      localDaemon: typeof parsed.localDaemon === "string" ? parsed.localDaemon : null,
      connectedDaemon: typeof parsed.connectedDaemon === "string" ? parsed.connectedDaemon : null,
      pid:
        typeof parsed.pid === "number" && Number.isInteger(parsed.pid) && parsed.pid > 0
          ? parsed.pid
          : null,
    };
  } catch {
    return { localDaemon: null, connectedDaemon: null, pid: null };
  }
}

function findUnusedPid(): number {
  for (let pid = 999_999; pid > 900_000; pid--) {
    if (!isProcessRunning(pid)) {
      return pid;
    }
  }
  throw new Error("Unable to find unused pid for stale pid fixture");
}

console.log("=== Daemon Stop (another home's daemon at this home's address) ===\n");

const port = await getAvailablePort();
const ownerHome = await mkdtemp(join(tmpdir(), "openkals-stop-owner-"));
const otherHome = await mkdtemp(join(tmpdir(), "openkals-stop-other-"));
const cliRoot = join(import.meta.dirname, "..");
const host = `127.0.0.1:${port}`;
const stalePid = findUnusedPid();

let workerProcess: ChildProcess | null = null;

try {
  console.log("Test 1: one home's daemon answers at the address another home's pid file names");
  // The worker runs without a supervisor, so no pid file records where it listens and
  // `daemon status` reads the address from config.json. Without this it read the default 6767
  // and the test passed only while the desktop daemon answered there.
  await writeFile(
    join(ownerHome, "config.json"),
    `${JSON.stringify({ version: 1, daemon: { listen: host, relay: { enabled: false } } }, null, 2)}\n`,
  );
  workerProcess = spawn(
    process.execPath,
    ["--import", "tsx", "../server/src/server/daemon-worker.ts"],
    {
      cwd: cliRoot,
      env: {
        ...process.env,
        ...testEnv,
        OPENKALS_HOME: ownerHome,
        OPENKALS_LISTEN: host,
        OPENKALS_RELAY_ENABLED: "false",
        CI: "true",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  await writeFile(
    join(otherHome, "openkals.pid"),
    `${JSON.stringify({ pid: stalePid, startedAt: new Date().toISOString(), listen: host }, null, 2)}\n`,
  );
  await waitFor(
    async () => (await readDaemonStatus(ownerHome)).connectedDaemon === "reachable",
    120000,
    "owner daemon did not become reachable in time",
  );
  console.log(`✓ owner daemon ${workerProcess.pid} answers at ${host}\n`);

  console.log("Test 2: `openkals daemon stop --home <other>` leaves the owner's daemon running");
  const stopResult =
    await $`OPENKALS_HOME=${otherHome} OPENKALS_LOCAL_SPEECH_AUTO_DOWNLOAD=${testEnv.OPENKALS_LOCAL_SPEECH_AUTO_DOWNLOAD} OPENKALS_DICTATION_ENABLED=${testEnv.OPENKALS_DICTATION_ENABLED} OPENKALS_VOICE_MODE_ENABLED=${testEnv.OPENKALS_VOICE_MODE_ENABLED} npx openkals daemon stop --home ${otherHome} --json`.nothrow();
  assert.strictEqual(stopResult.exitCode, 0, `stop should not fail: ${stopResult.stderr}`);
  await sleep(1500);
  assert(
    workerProcess.pid && isProcessRunning(workerProcess.pid),
    `the owner's daemon must survive another home's stop: ${stopResult.stdout}`,
  );
  assert.strictEqual(
    (await readDaemonStatus(ownerHome)).connectedDaemon,
    "reachable",
    "the owner's daemon should still answer",
  );
  console.log("✓ another home's stop left the daemon running\n");
} finally {
  if (workerProcess?.pid && isProcessRunning(workerProcess.pid)) {
    workerProcess.kill("SIGTERM");
    await waitFor(
      () => !isProcessRunning(workerProcess!.pid ?? -1),
      5000,
      "worker cleanup timed out",
    ).catch(() => {
      workerProcess?.kill("SIGKILL");
    });
  }
  await rm(ownerHome, { recursive: true, force: true });
  await rm(otherHome, { recursive: true, force: true });
}

console.log("=== Daemon stop leaves another home's daemon alone ===");
