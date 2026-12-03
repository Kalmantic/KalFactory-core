import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { watchProcessTree } from "../../utils/tree-kill.js";
import { AgentStorage, type StoredAgentRecord } from "./agent-storage.js";
import { prepareRecordedProcessRecovery } from "./recorded-process-recovery.js";

const observation = {
  root: { pid: 41000, parentPid: 40000, startedAt: "original owner", state: "S", command: "node" },
  processes: [
    { pid: 41001, parentPid: 41000, startedAt: "original worker", state: "S", command: "node" },
  ],
};
function fixture(): StoredAgentRecord {
  return {
    id: "stale",
    provider: "pi",
    cwd: "/tmp/recorded-workspace",
    createdAt: "2026-11-16T00:00:00.000Z",
    updatedAt: "2026-11-16T01:00:00.000Z",
    lastActivityAt: "2026-11-16T01:00:00.000Z",
    lastStatus: "idle",
    labels: { "user-model-pin": "required" },
    config: { model: "fixture/cheap" },
    persistence: {
      provider: "pi",
      sessionId: "quiet-owner",
      metadata: { runtimeObservedProcessTree: observation },
    },
  };
}

let root: string;
let storagePath: string;
let storage: AgentStorage;
const logger = createTestLogger();
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "openkals-recorded-recovery-"));
  storagePath = path.join(root, "agents");
  storage = new AgentStorage(storagePath, logger);
  await storage.upsert(fixture());
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

test("commits every ownership fence before cleanup and preserves pins, archive and activity", async () => {
  await storage.upsert({ ...fixture(), archivedAt: "2026-11-16T01:01:00.000Z" });
  await storage.upsert({ ...fixture(), id: "other" });
  const stopProcesses = vi.fn(async () => {
    const records = await new AgentStorage(storagePath, logger).list();
    expect(
      records.map((record) => record.persistence?.metadata?.runtimeCleanupUnconfirmed),
    ).toEqual([true, true]);
    return "observed-stopped" as const;
  });
  const recovery = await prepareRecordedProcessRecovery({ storage, logger, stopProcesses });
  await expect(recovery.cleanup).resolves.toEqual({
    checked: 2,
    observedStopped: 2,
    unconfirmed: 0,
    invalid: 0,
  });
  const record = await new AgentStorage(storagePath, logger).get("stale");
  expect(record).toMatchObject({
    config: { model: "fixture/cheap" },
    labels: { "user-model-pin": "required" },
    archivedAt: "2026-11-16T01:01:00.000Z",
    lastActivityAt: fixture().lastActivityAt,
    persistence: {
      metadata: {
        runtimeCleanupUnconfirmed: true,
        runtimeObservedCleanup: { status: "observed-stopped" },
      },
    },
  });
  expect(stopProcesses).toHaveBeenCalledTimes(2);
});

test.runIf(process.platform !== "win32")(
  "recovers an observed orphan from an older archived closed owner before admitting replacement work",
  async () => {
    const pidFile = path.join(root, "worker.pid");
    const owner = spawn(
      process.execPath,
      [
        "-e",
        String.raw`
      const worker = require('node:child_process').spawn(process.execPath, ['-e',
        "require('node:fs').writeFileSync(process.argv[1],String(process.pid));setInterval(()=>{},1000)",
        process.argv[1]], {detached:true,stdio:'ignore'});
      worker.unref();setInterval(()=>{},1000);
    `,
        pidFile,
      ],
      { stdio: "ignore" },
    );
    const watch = watchProcessTree(owner)!;
    let workerPid: number | undefined;
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    try {
      await vi.waitFor(
        async () => {
          workerPid = Number(await readFile(pidFile, "utf8"));
          expect(watch.snapshot()?.processes.some((row) => row.pid === workerPid)).toBe(true);
        },
        { timeout: 5_000 },
      );
      const recorded = (await watch.stop())!;
      const exited = once(owner, "exit");
      owner.kill("SIGKILL");
      await exited;
      await storage.upsert({
        ...fixture(),
        lastStatus: "closed",
        archivedAt: "2026-11-16T01:01:00.000Z",
        persistence: {
          ...fixture().persistence!,
          metadata: { runtimeObservedProcessTree: recorded },
        },
      });
      const recovery = await prepareRecordedProcessRecovery({ storage, logger });
      expect((await storage.get("stale"))?.persistence?.metadata?.runtimeCleanupUnconfirmed).toBe(
        true,
      );
      await expect(recovery.cleanup).resolves.toEqual({
        checked: 1,
        observedStopped: 1,
        unconfirmed: 0,
        invalid: 0,
      });
      await vi.waitFor(() => expect(alive(workerPid!)).toBe(false));
      expect(await new AgentStorage(storagePath, logger).get("stale")).toMatchObject({
        lastStatus: "closed",
        archivedAt: "2026-11-16T01:01:00.000Z",
        config: { model: "fixture/cheap" },
        labels: { "user-model-pin": "required" },
        persistence: {
          metadata: {
            runtimeCleanupUnconfirmed: true,
            runtimeObservedCleanup: { status: "observed-stopped" },
          },
        },
      });
    } finally {
      await watch.stop();
      if (owner.exitCode === null && owner.signalCode === null) {
        const exited = once(owner, "exit");
        owner.kill("SIGKILL");
        await exited;
      }
      if (workerPid && alive(workerPid)) process.kill(workerPid, "SIGKILL");
      if (workerPid) await vi.waitFor(() => expect(alive(workerPid!)).toBe(false));
    }
  },
  10_000,
);

test.each([
  { name: "a clean closed owner", record: { ...fixture(), lastStatus: "closed" as const } },
  {
    name: "legacy missing evidence",
    record: {
      ...fixture(),
      persistence: { provider: "pi", sessionId: "quiet-owner", metadata: {} },
    },
  },
])("does not invent ownership for $name", async ({ record }) => {
  await storage.upsert(record);
  const stopProcesses = vi.fn(async () => "observed-stopped" as const);
  const recovery = await prepareRecordedProcessRecovery({
    storage,
    logger,
    stopProcesses,
    inspectProcesses: async (observations) => observations.map(() => "observed-stopped"),
  });
  await expect(recovery.cleanup).resolves.toEqual({
    checked: 0,
    observedStopped: 0,
    unconfirmed: 0,
    invalid: 0,
  });
  expect(stopProcesses).not.toHaveBeenCalled();
  expect(
    (await storage.get("stale"))?.persistence?.metadata?.runtimeCleanupUnconfirmed,
  ).toBeUndefined();
});

test("invalid recordings remain fenced without sending process signals", async () => {
  await storage.upsert({
    ...fixture(),
    persistence: {
      provider: "pi",
      sessionId: "quiet-owner",
      metadata: { runtimeObservedProcessTree: { pid: 41000 } },
    },
  });
  const stopProcesses = vi.fn(async () => "observed-stopped" as const);
  const recovery = await prepareRecordedProcessRecovery({ storage, logger, stopProcesses });
  await expect(recovery.cleanup).resolves.toEqual({
    checked: 1,
    observedStopped: 0,
    unconfirmed: 0,
    invalid: 1,
  });
  expect(stopProcesses).not.toHaveBeenCalled();
  expect((await storage.get("stale"))?.persistence?.metadata).toMatchObject({
    runtimeCleanupUnconfirmed: true,
    runtimeObservedCleanup: { status: "invalid-recording" },
  });
});

test.each(["observed-live", "inspection-unconfirmed"] as const)(
  "closed owners remain fenced when saved inspection reports %s",
  async (status) => {
    await storage.upsert({
      ...fixture(),
      lastStatus: "closed",
      archivedAt: "2026-11-16T01:01:00.000Z",
    });
    const stopProcesses = vi.fn(async () => {
      expect((await storage.get("stale"))?.persistence?.metadata?.runtimeCleanupUnconfirmed).toBe(
        true,
      );
      return "cleanup-unconfirmed" as const;
    });
    const inspectProcesses = vi.fn(async () => [status]);
    const recovery = await prepareRecordedProcessRecovery({
      storage,
      logger,
      stopProcesses,
      inspectProcesses,
    });
    await expect(recovery.cleanup).resolves.toEqual({
      checked: 1,
      observedStopped: 0,
      unconfirmed: 1,
      invalid: 0,
    });
    expect(inspectProcesses).toHaveBeenCalledExactlyOnceWith([observation]);
    expect((await storage.get("stale"))?.archivedAt).toBe("2026-11-16T01:01:00.000Z");
    expect(stopProcesses).toHaveBeenCalledTimes(1);
  },
);

test("invalid closed recordings are fenced without sending signals", async () => {
  await storage.upsert({
    ...fixture(),
    lastStatus: "closed",
    persistence: {
      ...fixture().persistence!,
      metadata: { runtimeObservedProcessTree: null },
    },
  });
  const stopProcesses = vi.fn(async () => "observed-stopped" as const);
  const recovery = await prepareRecordedProcessRecovery({ storage, logger, stopProcesses });
  await expect(recovery.cleanup).resolves.toEqual({
    checked: 1,
    observedStopped: 0,
    unconfirmed: 0,
    invalid: 1,
  });
  expect(stopProcesses).not.toHaveBeenCalled();
  expect((await storage.get("stale"))?.persistence?.metadata?.runtimeCleanupUnconfirmed).toBe(true);
});

test.each([undefined, null])(
  "rechecking an already fenced owner preserves its cleared display error (%s)",
  async (cleared) => {
    await storage.upsert({
      ...fixture(),
      lastStatus: "closed",
      archivedAt: "2026-11-16T01:01:00.000Z",
      lastError: cleared,
      persistence: {
        ...fixture().persistence!,
        metadata: { runtimeObservedProcessTree: observation, runtimeCleanupUnconfirmed: true },
      },
    });
    const recovery = await prepareRecordedProcessRecovery({
      storage,
      logger,
      stopProcesses: async () => "observed-stopped",
    });
    await recovery.cleanup;
    const restored = await new AgentStorage(storagePath, logger).get("stale");
    expect(restored?.lastError).toBe(cleared);
    expect(restored?.lastStatus).toBe("closed");
    expect(restored?.archivedAt).toBe("2026-11-16T01:01:00.000Z");
    expect(restored?.persistence?.metadata?.runtimeCleanupUnconfirmed).toBe(true);
  },
);

test("a failed cleanup retains its durable fence and reports uncertainty", async () => {
  const recovery = await prepareRecordedProcessRecovery({
    storage,
    logger,
    stopProcesses: async () => {
      throw new Error("Controlled process inspection failure");
    },
  });
  await expect(recovery.cleanup).resolves.toEqual({
    checked: 1,
    observedStopped: 0,
    unconfirmed: 1,
    invalid: 0,
  });
  expect(
    (await new AgentStorage(storagePath, logger).get("stale"))?.persistence?.metadata,
  ).toMatchObject({
    runtimeCleanupUnconfirmed: true,
    runtimeObservedCleanup: { status: "cleanup-unconfirmed" },
  });
});

test("a late cleanup result cannot overwrite a newer runtime inventory", async () => {
  const gate = Promise.withResolvers<"observed-stopped">();
  const recovery = await prepareRecordedProcessRecovery({
    storage,
    logger,
    stopProcesses: () => gate.promise,
  });
  const newer = {
    ...fixture(),
    config: { model: "fixture/new-cheap-model" },
    persistence: {
      provider: "pi",
      sessionId: "new-owner",
      metadata: {
        runtimeObservedProcessTree: { ...observation, root: { ...observation.root, pid: 42000 } },
      },
    },
  };
  await storage.upsert(newer);
  gate.resolve("observed-stopped");
  await recovery.cleanup;
  expect(await new AgentStorage(storagePath, logger).get("stale")).toEqual(newer);
});

test("a real fence write failure aborts preparation before any cleanup can signal", async () => {
  await rename(storagePath, `${storagePath}.retained`);
  await writeFile(storagePath, "Block the record directory for this disposable write-failure test");
  const stopProcesses = vi.fn(async () => "observed-stopped" as const);
  await expect(
    prepareRecordedProcessRecovery({ storage, logger, stopProcesses }),
  ).rejects.toMatchObject({ code: expect.stringMatching(/ENOTDIR|EEXIST/) });
  expect(stopProcesses).not.toHaveBeenCalled();
});
