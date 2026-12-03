#!/usr/bin/env npx tsx

/**
 * Regression: a Medic the app started must leave when it is told to stop. The app starts
 * `medic run` with an IPC channel, and that channel kept the process alive after Medic had
 * stopped its checks. The app restarts Medic only when it exits, so a Medic that stopped but
 * never exited was never replaced, and no run was watched for hours.
 *
 * Medic runs on a throwaway home against a port nothing listens on, so it never reaches a real
 * daemon.
 */

import assert from "node:assert";
import { fork } from "node:child_process";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getAvailablePort } from "./helpers/network.ts";

const cli = join(import.meta.dirname, "..", "bin", "openkals");

async function waitFor(check: () => Promise<boolean>, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

const home = await mkdtemp(join(tmpdir(), "openkals-medic-stop-"));
const port = await getAvailablePort();
const medic = fork(cli, ["medic", "run", "--host", `127.0.0.1:${String(port)}`], {
  env: { ...process.env, OPENKALS_HOME: home },
  stdio: ["ignore", "ignore", "ignore", "ipc"],
});
const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) =>
  medic.once("exit", (code, signal) => resolve({ code, signal })),
);

try {
  const checking = await waitFor(
    () =>
      access(join(home, "medic", "heartbeat.json")).then(
        () => true,
        () => false,
      ),
    30_000,
  );
  assert.ok(checking, "Medic never started its first check");

  medic.kill("SIGTERM");
  const result = await Promise.race([
    exited,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 15_000)),
  ]);
  assert.ok(result, "Medic stopped checking but did not exit within 15 s of SIGTERM");
  assert.equal(
    result.code,
    0,
    `Medic exited with ${String(result.code)} / ${String(result.signal)}`,
  );
  console.log("✓ a Medic started with an IPC channel exits when stopped");
} finally {
  if (medic.exitCode === null && medic.signalCode === null) medic.kill("SIGKILL");
  await rm(home, { recursive: true, force: true });
}
