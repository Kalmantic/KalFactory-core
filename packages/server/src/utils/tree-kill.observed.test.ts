import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import {
  inspectObservedProcessTrees,
  stopObservedProcessTree,
  watchProcessTree,
} from "./tree-kill.js";
import * as spawnUtils from "./spawn.js";

afterEach(() => vi.restoreAllMocks());

test("inspects all closed inventories once and distinguishes departed, live and uncertain identities without signals", async () => {
  const startedAt = "Tue Nov 17 12:00:00 2026";
  const original = { pid: 41000, parentPid: 1, startedAt, state: "S", command: "node" };
  const observation = (pid: number) => ({ root: { ...original, pid }, processes: [] });
  const row = (pid: number, birth = startedAt, state = "S", command = "node") =>
    `${pid} 1 ${birth} ${state} ${command}`;
  const execute = vi.spyOn(spawnUtils, "execCommand").mockResolvedValue({
    stdout: [
      row(41000),
      row(41001, "Mon Nov 16 12:00:00 2026"),
      row(41002, startedAt, "S", "execed-worker"),
      row(41003, startedAt, "Z"),
    ].join("\n"),
    stderr: "",
  });
  const signal = vi.spyOn(process, "kill");
  await expect(
    inspectObservedProcessTrees([
      observation(41000),
      observation(41001),
      observation(41002),
      observation(41003),
      observation(41004),
      { root: { ...original, pid: 41005 }, processes: [original] },
    ]),
  ).resolves.toEqual([
    "observed-live",
    "observed-stopped",
    "inspection-unconfirmed",
    "observed-stopped",
    "observed-stopped",
    "observed-live",
  ]);
  expect(execute).toHaveBeenCalledTimes(1);
  expect(signal).not.toHaveBeenCalled();
});

test("failed inspection retains uncertainty for every claimed closed inventory without signals", async () => {
  vi.spyOn(spawnUtils, "execCommand").mockRejectedValue(new Error("Controlled inspection failure"));
  const signal = vi.spyOn(process, "kill");
  const root = { pid: 41000, parentPid: 1, startedAt: "original", state: "S", command: "node" };
  await expect(
    inspectObservedProcessTrees([
      { root, processes: [] },
      { root: { ...root, pid: 41001 }, processes: [] },
    ]),
  ).resolves.toEqual(["inspection-unconfirmed", "inspection-unconfirmed"]);
  expect(signal).not.toHaveBeenCalled();
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test.runIf(process.platform !== "win32")(
  "stops a recorded live owner even when the retained process list omits its root header",
  async () => {
    const owner = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
    const watch = watchProcessTree(owner)!;
    try {
      await vi.waitFor(() => expect(watch.snapshot()?.root.pid).toBe(owner.pid), {
        timeout: 5_000,
      });
      const observation = { ...(await watch.stop())!, processes: [] };
      const target = { pid: owner.pid, kill: vi.fn(() => false) };
      await expect(
        stopObservedProcessTree({
          child: target,
          observation,
          options: { gracefulTimeoutMs: 100, forceTimeoutMs: 100 },
        }),
      ).resolves.toBe("observed-stopped");
      expect(alive(owner.pid!)).toBe(false);
      expect(target.kill).not.toHaveBeenCalled();
    } finally {
      await watch.stop();
      if (owner.exitCode === null && owner.signalCode === null) {
        const exited = once(owner, "exit");
        owner.kill("SIGKILL");
        await exited;
      }
    }
  },
  10_000,
);

test
  .runIf(process.platform !== "win32")
  .each(["startedAt", "command", "inspection", "force-inspection"] as const)(
  "withholds signals when observed worker %s cannot be verified after owner exit",
  async (failure) => {
    const cwd = await mkdtemp(join(tmpdir(), "openkals-observed-identity-"));
    const pidFile = join(cwd, "worker.pid");
    const owner = spawn(
      process.execPath,
      [
        "-e",
        String.raw`
      const worker = require('node:child_process').spawn(process.execPath, ['-e',
        "process.on('SIGTERM',()=>{});require('node:fs').writeFileSync(process.argv[1],String(process.pid));setInterval(()=>{},1000)",
        process.argv[1]], {detached:true,stdio:'ignore'});
      worker.unref();setInterval(()=>{},1000);
    `,
        pidFile,
      ],
      { stdio: "ignore" },
    );
    const watch = watchProcessTree(owner)!;
    let workerPid: number | undefined;
    try {
      await vi.waitFor(
        async () => {
          workerPid = Number(await readFile(pidFile, "utf8"));
          expect(watch.snapshot()?.processes.some((row) => row.pid === workerPid)).toBe(true);
        },
        { timeout: 5_000 },
      );
      const observation = (await watch.stop())!;
      const exited = once(owner, "exit");
      owner.kill("SIGKILL");
      await exited;
      if (failure === "inspection") {
        vi.spyOn(spawnUtils, "execCommand").mockRejectedValueOnce(
          new Error("Controlled inspection failure"),
        );
      } else if (failure === "force-inspection") {
        const execute = spawnUtils.execCommand;
        let tableReads = 0;
        vi.spyOn(spawnUtils, "execCommand").mockImplementation(async (...args) => {
          if (args[1].includes("-A") && ++tableReads === 2)
            throw new Error("Controlled force-phase inspection failure");
          return execute(...args);
        });
      } else {
        observation.processes = observation.processes.map((row) =>
          row.pid === workerPid ? { ...row, [failure]: `${row[failure]} changed` } : row,
        );
      }
      const savedTarget = { pid: owner.pid, kill: vi.fn(() => false) };
      await expect(
        stopObservedProcessTree({
          child: savedTarget,
          observation,
          options: { gracefulTimeoutMs: 25, forceTimeoutMs: 25 },
        }),
      ).resolves.toBe("cleanup-unconfirmed");
      expect(savedTarget.kill).not.toHaveBeenCalled();
      expect(alive(workerPid!)).toBe(true);
    } finally {
      vi.restoreAllMocks();
      await watch.stop();
      if (owner.exitCode === null && owner.signalCode === null) {
        const exited = once(owner, "exit");
        owner.kill("SIGKILL");
        await exited;
      }
      if (workerPid && alive(workerPid)) process.kill(workerPid, "SIGKILL");
      if (workerPid) await vi.waitFor(() => expect(alive(workerPid!)).toBe(false));
      await rm(cwd, { recursive: true, force: true });
    }
  },
);
