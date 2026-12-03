import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { terminateWithTreeKill } from "./tree-kill.js";
import * as spawnUtils from "./spawn.js";

const pollIntervalMs = 50;

let tempDir: string | null = null;
let ownerProcess: ChildProcess | null = null;
let descendantPid: number | null = null;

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

async function readPidFileNumber(filePath: string): Promise<number | null> {
  try {
    const raw = (await readFile(filePath, "utf-8")).trim();
    const pid = Number.parseInt(raw, 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function killIfRunning(pid: number | null | undefined): void {
  if (!pid || !isProcessRunning(pid)) return;
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Ignore cleanup races.
  }
}

function spawnOwnerWithDescendant(options: {
  childPidPath: string;
  detachedDescendant: boolean;
  ownerIgnoresSigterm?: boolean;
  descendantIgnoresSigterm?: boolean;
  grandchildOnSigtermPidPath?: string;
}): ChildProcess {
  const descendantOptions = options.detachedDescendant
    ? '{ detached: true, stdio: "ignore" }'
    : '{ stdio: "ignore" }';
  const childUnref = options.detachedDescendant ? "child.unref();" : "";
  const forkOnTerm = options.grandchildOnSigtermPidPath
    ? `const grandchild = require("node:child_process").spawn(process.execPath, ["-e", 'process.on("SIGTERM",()=>{});setInterval(()=>{},1000)'], {detached:true,stdio:"ignore"}); fs.writeFileSync(${JSON.stringify(options.grandchildOnSigtermPidPath)}, String(grandchild.pid)); grandchild.unref();`
    : "";

  return spawn(
    process.execPath,
    [
      "-e",
      `
        const { spawn } = require("node:child_process");
        ${options.ownerIgnoresSigterm === false ? "" : 'process.on("SIGTERM", () => {});'}
        const child = spawn(process.execPath, [
          "-e",
          ${JSON.stringify(`
            const fs = require("node:fs");
            ${options.descendantIgnoresSigterm === false ? "" : `process.on("SIGTERM", () => {${forkOnTerm}});`}
            fs.writeFileSync(${JSON.stringify(options.childPidPath)}, String(process.pid));
            setInterval(() => {}, 1000);
          `)}
        ], ${descendantOptions});
        ${childUnref}
        setInterval(() => {}, 1000);
      `,
    ],
    { stdio: "ignore" },
  );
}

async function waitForFixtureReady(childPidPath: string): Promise<void> {
  await waitFor(
    async () => {
      descendantPid = await readPidFileNumber(childPidPath);
      return (
        isProcessRunning(ownerProcess?.pid ?? -1) &&
        descendantPid !== null &&
        isProcessRunning(descendantPid)
      );
    },
    5000,
    "owner descendant did not become running in time",
  );
}

async function expectOwnerAndDescendantStopped(message: string): Promise<void> {
  await waitFor(
    () => !isProcessRunning(ownerProcess?.pid ?? -1) && !isProcessRunning(descendantPid ?? -1),
    5000,
    message,
  );
}

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  if (tempDir) killIfRunning(await readPidFileNumber(join(tempDir, "grandchild.pid")));
  killIfRunning(ownerProcess?.pid);
  killIfRunning(descendantPid);
  ownerProcess = null;
  descendantPid = null;

  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
    tempDir = null;
  }
});

describe("terminateWithTreeKill", () => {
  test.runIf(process.platform !== "win32").each([
    { scanDelay: "1.2", expected: "terminated" },
    { scanDelay: "5.5", expected: "kill-timeout" },
  ] as const)(
    "a $scanDelay second full-table scan retains bounded, verified tree cleanup",
    async ({ scanDelay, expected }) => {
      tempDir = await mkdtemp(join(tmpdir(), "openkals-delayed-inspection-"));
      const childPidPath = join(tempDir, "descendant.pid");
      ownerProcess = spawnOwnerWithDescendant({
        childPidPath,
        detachedDescendant: true,
        ownerIgnoresSigterm: false,
        descendantIgnoresSigterm: false,
      });
      await waitForFixtureReady(childPidPath);
      await writeFile(
        join(tempDir, "ps"),
        `#!/bin/sh\nif [ "$1" = "-A" ]; then /bin/sleep ${scanDelay}; fi\nexec /bin/ps "$@"\n`,
        { mode: 0o755 },
      );
      vi.stubEnv("PATH", `${tempDir}:${process.env.PATH}`);
      const result = await terminateWithTreeKill(ownerProcess, {
        gracefulTimeoutMs: 1_000,
        forceTimeoutMs: 1_000,
      });
      expect(result).toBe(expected);
      if (result === "terminated") {
        await expectOwnerAndDescendantStopped("a slow inspected tree left a worker running");
      } else {
        expect(isProcessRunning(descendantPid!)).toBe(true);
      }
    },
    15_000,
  );

  test.runIf(process.platform !== "win32")(
    "discovers a new descendant forked during graceful shutdown after its owner exits",
    async () => {
      tempDir = await mkdtemp(join(tmpdir(), "openkals-fork-during-close-"));
      const childPidPath = join(tempDir, "descendant.pid");
      const grandchildPidPath = join(tempDir, "grandchild.pid");
      ownerProcess = spawnOwnerWithDescendant({
        childPidPath,
        detachedDescendant: true,
        ownerIgnoresSigterm: false,
        grandchildOnSigtermPidPath: grandchildPidPath,
      });
      await waitForFixtureReady(childPidPath);
      const result = await terminateWithTreeKill(ownerProcess, {
        gracefulTimeoutMs: 500,
        forceTimeoutMs: 2000,
      });
      const grandchildPid = await readPidFileNumber(grandchildPidPath);
      expect(grandchildPid).toBeTypeOf("number");
      expect(result).toBe("killed");
      await waitFor(
        () => !isProcessRunning(grandchildPid!),
        1000,
        "a shutdown-spawned grandchild survived",
      );
      await expectOwnerAndDescendantStopped("a known shutdown owner survived");
    },
  );

  test.runIf(process.platform !== "win32")(
    "keeps graceful cleanup when the owner and its detached child both stop",
    async () => {
      tempDir = await mkdtemp(join(tmpdir(), "openkals-graceful-tree-"));
      const childPidPath = join(tempDir, "descendant.pid");
      ownerProcess = spawnOwnerWithDescendant({
        childPidPath,
        detachedDescendant: true,
        ownerIgnoresSigterm: false,
        descendantIgnoresSigterm: false,
      });
      await waitForFixtureReady(childPidPath);
      const forced = vi.fn();
      expect(
        await terminateWithTreeKill(ownerProcess, {
          gracefulTimeoutMs: 1000,
          forceTimeoutMs: 1000,
          onForceSignal: forced,
        }),
      ).toBe("terminated");
      expect(forced).not.toHaveBeenCalled();
      await expectOwnerAndDescendantStopped("a graceful tree left an owned process running");
    },
  );

  test.runIf(process.platform !== "win32")(
    "still escalates the owned parent when inspection fails, without claiming tree cleanup",
    async () => {
      vi.spyOn(spawnUtils, "execCommand").mockRejectedValue(new Error("process table unavailable"));
      const kill = vi.fn((_signal?: NodeJS.Signals | number) => true);
      const result = await terminateWithTreeKill(
        { pid: 2000001, kill },
        {
          gracefulTimeoutMs: 1,
          forceTimeoutMs: 1,
        },
      );
      expect(kill.mock.calls.map((args) => args[0])).toEqual(["SIGTERM", "SIGKILL"]);
      expect(result).toBe("kill-timeout");
    },
  );

  test.runIf(process.platform !== "win32")(
    "does not signal a descendant PID whose recorded identity changed",
    async () => {
      const ownerPid = 2000001;
      const childPid = 2000002;
      const initial = `${ownerPid} 1 Mon Nov 16 02:00:00 2026 S owner\n${childPid} ${ownerPid} Mon Nov 16 02:00:00 2026 S child\n`;
      const reused = `${childPid} 1 Mon Nov 16 02:00:01 2026 S unrelated\n`;
      vi.spyOn(spawnUtils, "execCommand")
        .mockResolvedValueOnce({ stdout: initial, stderr: "" })
        .mockResolvedValue({ stdout: reused, stderr: "" });
      const kill = vi.spyOn(process, "kill").mockReturnValue(true);
      const result = await terminateWithTreeKill(
        { pid: ownerPid, kill: () => true },
        {
          gracefulTimeoutMs: 1,
          forceTimeoutMs: 1,
        },
      );
      expect(result).toBe("kill-timeout");
      expect(kill.mock.calls).toEqual([
        [childPid, "SIGTERM"],
        [ownerPid, "SIGTERM"],
      ]);
    },
  );

  test.runIf(process.platform !== "win32")(
    "does not confirm cleanup when forceful descendant termination is refused",
    async () => {
      tempDir = await mkdtemp(join(tmpdir(), "openkals-refused-child-kill-"));
      const childPidPath = join(tempDir, "descendant.pid");
      ownerProcess = spawnOwnerWithDescendant({
        childPidPath,
        detachedDescendant: true,
        ownerIgnoresSigterm: false,
      });
      await waitForFixtureReady(childPidPath);
      const originalKill = process.kill.bind(process);
      vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
        if (pid === descendantPid && signal === "SIGKILL") {
          throw Object.assign(new Error("controlled permission failure"), { code: "EPERM" });
        }
        return originalKill(pid, signal);
      });
      const result = await terminateWithTreeKill(ownerProcess, {
        gracefulTimeoutMs: 50,
        forceTimeoutMs: 50,
      });
      expect(result).toBe("kill-timeout");
      expect(isProcessRunning(descendantPid!)).toBe(true);
      expect(isProcessRunning(ownerProcess.pid!)).toBe(false);
    },
  );

  test.runIf(process.platform !== "win32")(
    "escalates a surviving descendant even after its parent exits on SIGTERM",
    async () => {
      tempDir = await mkdtemp(join(tmpdir(), "openkals-parent-exits-first-"));
      const childPidPath = join(tempDir, "descendant.pid");
      ownerProcess = spawnOwnerWithDescendant({
        childPidPath,
        detachedDescendant: true,
        ownerIgnoresSigterm: false,
      });
      await waitForFixtureReady(childPidPath);

      const result = await terminateWithTreeKill(ownerProcess, {
        gracefulTimeoutMs: 100,
        forceTimeoutMs: 2000,
      });

      expect(result).toBe("killed");
      await expectOwnerAndDescendantStopped("an orphan survived its owner's acknowledged exit");
    },
  );

  test.runIf(process.platform === "win32")(
    "kills Windows descendants through taskkill tree cleanup",
    async () => {
      tempDir = await mkdtemp(join(tmpdir(), "openkals-server-tree-kill-"));
      const childPidPath = join(tempDir, "descendant.pid");

      ownerProcess = spawnOwnerWithDescendant({
        childPidPath,
        detachedDescendant: false,
      });
      expect(ownerProcess.pid).toBeTypeOf("number");
      await waitForFixtureReady(childPidPath);

      const result = await terminateWithTreeKill(ownerProcess, {
        gracefulTimeoutMs: 2000,
        forceTimeoutMs: 2000,
      });

      // tree-kill uses taskkill /T /F on Windows, so the first signal is already forceful.
      expect(result).toBe("terminated");
      await expectOwnerAndDescendantStopped(
        "owner or Windows descendant survived terminateWithTreeKill",
      );
    },
  );

  test.runIf(process.platform !== "win32")(
    "force-kills descendants that started their own process group",
    async () => {
      tempDir = await mkdtemp(join(tmpdir(), "openkals-server-tree-kill-"));
      const childPidPath = join(tempDir, "descendant.pid");

      ownerProcess = spawnOwnerWithDescendant({
        childPidPath,
        detachedDescendant: true,
      });
      expect(ownerProcess.pid).toBeTypeOf("number");
      await waitForFixtureReady(childPidPath);

      const result = await terminateWithTreeKill(ownerProcess, {
        gracefulTimeoutMs: 100,
        forceTimeoutMs: 2000,
      });

      expect(result).toBe("killed");
      await expectOwnerAndDescendantStopped(
        "owner or separate-process-group descendant survived terminateWithTreeKill",
      );
    },
  );
});
