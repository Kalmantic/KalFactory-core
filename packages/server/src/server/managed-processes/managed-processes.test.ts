import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import { createTestLogger } from "../../test-utils/test-logger.js";
import {
  createManagedProcessRegistry,
  createPidTarget,
  createSystemManagedProcessTable,
  type ManagedProcessCommandRunner,
  type ManagedProcessInspection,
  type ManagedProcessRecord,
  type ManagedProcessSnapshot,
  type ManagedProcessTable,
} from "./managed-processes.js";
import { spawnProcess } from "../../utils/spawn.js";
import {
  terminateWithTreeKill,
  type ProcessTerminator,
  type TreeKillTarget,
} from "../../utils/tree-kill.js";

let tempHome: string | null = null;

afterEach(async () => {
  if (tempHome) {
    await rm(tempHome, { recursive: true, force: true });
    tempHome = null;
  }
});

describe("managed process registry", () => {
  test("retains an orphaned native child's ownership across a registry restart", async () => {
    tempHome = await mkdtemp(path.join(tmpdir(), "openkals-managed-processes-"));
    const ownerScript = path.join(tempHome, "owner.cjs");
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
    const owner = spawnProcess(process.execPath, [ownerScript], {
      cwd: tempHome,
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    const processTable = createSystemManagedProcessTable();
    let childPid: number | undefined;
    try {
      const [message] = await once(owner, "message", { signal: AbortSignal.timeout(2_000) });
      childPid = Number(message);
      expect(Number.isInteger(childPid) && childPid > 0).toBe(true);
      const childIdentity = await processTable.inspect(childPid);
      expect(childIdentity.status).toBe("alive");
      const registry = createManagedProcessRegistry({
        openkalsHome: tempHome,
        processTable,
        // Reproduce an incomplete stop: the owner dies but the detached child
        // survives. The registry must preserve this uncertainty, not infer it.
        terminateProcess: async () => {
          const exited = once(owner, "exit");
          owner.kill("SIGKILL");
          await exited;
          return "kill-timeout";
        },
        logger: createTestLogger(),
      });
      const record = await registry.record({
        owner: { provider: "opencode", kind: "helper-server" },
        pid: owner.pid!,
        command: process.execPath,
        args: [ownerScript],
      });
      expect((await registry.reapStale()).errors).toEqual([
        {
          id: record.id,
          message: "Managed helper process-tree cleanup is unconfirmed; ownership record retained.",
        },
      ]);
      expect(await processTable.inspect(owner.pid!)).toEqual({ status: "not-found" });
      expect(await processTable.inspect(childPid)).toEqual(childIdentity);

      const terminator = new FakeProcessTerminator();
      const restartedRegistry = createManagedProcessRegistry({
        openkalsHome: tempHome,
        processTable,
        terminateProcess: terminator.terminate,
        logger: createTestLogger(),
      });
      expect(await restartedRegistry.reapStale()).toEqual({
        checked: 1,
        dead: 1,
        mismatched: 0,
        removed: 0,
        terminated: 0,
        errors: [
          {
            id: record.id,
            message:
              "Managed helper process-tree cleanup is unconfirmed; ownership record retained.",
          },
        ],
      });
      expect(await restartedRegistry.list()).toEqual([
        { ...record, cleanup: { status: "unconfirmed" } },
      ]);
      expect(terminator.terminatedPids).toEqual([]);
      expect(await processTable.inspect(childPid)).toEqual(childIdentity);
    } finally {
      if (owner.exitCode === null && owner.signalCode === null) owner.kill("SIGKILL");
      if (childPid) {
        const cleanup = await terminateWithTreeKill(createPidTarget(childPid), {
          gracefulTimeoutMs: 1_000,
          forceTimeoutMs: 1_000,
        });
        expect(["terminated", "killed"]).toContain(cleanup);
      }
    }
  });

  test.each([
    { nextOwner: "missing", dead: 1, mismatched: 0, attempts: 0 },
    { nextOwner: "reused", dead: 0, mismatched: 1, attempts: 0 },
    { nextOwner: "original", dead: 0, mismatched: 0, attempts: 1 },
  ])("keeps interrupted cleanup through restart with $nextOwner owner", async (scenario) => {
    tempHome = await mkdtemp(path.join(tmpdir(), "openkals-managed-processes-"));
    const snapshot = {
      pid: 4107,
      commandLine: "opencode serve --port 4107",
      startedAt: "original-start",
    };
    let recordedBeforeSignal: ManagedProcessRecord[] = [];
    const registry = createManagedProcessRegistry({
      openkalsHome: tempHome,
      processTable: new FakeProcessTable([snapshot]),
      terminateProcess: async () => {
        recordedBeforeSignal = await registry.list();
        throw new Error("termination interrupted");
      },
      logger: createTestLogger(),
    });
    const record = await registry.record({
      owner: { provider: "opencode", kind: "helper-server" },
      pid: 4107,
      command: "opencode",
      args: ["serve", "--port", "4107"],
    });
    expect((await registry.reapStale()).errors).toEqual([
      { id: record.id, message: "termination interrupted" },
    ]);
    const uncertain = { ...record, cleanup: { status: "unconfirmed" } };
    expect(recordedBeforeSignal).toEqual([uncertain]);

    const terminator = new FakeProcessTerminator();
    const nextSnapshots =
      scenario.nextOwner === "missing"
        ? []
        : [
            {
              ...snapshot,
              startedAt: scenario.nextOwner === "reused" ? "replacement-start" : snapshot.startedAt,
            },
          ];
    const restartedRegistry = createManagedProcessRegistry({
      openkalsHome: tempHome,
      processTable: new FakeProcessTable(nextSnapshots),
      terminateProcess: terminator.terminate,
      logger: createTestLogger(),
    });
    expect(await restartedRegistry.reapStale()).toEqual({
      checked: 1,
      dead: scenario.dead,
      mismatched: scenario.mismatched,
      removed: 0,
      terminated: 0,
      errors: [
        {
          id: record.id,
          message: "Managed helper process-tree cleanup is unconfirmed; ownership record retained.",
        },
      ],
    });
    expect(terminator.terminatedPids).toHaveLength(scenario.attempts);
    expect(await restartedRegistry.list()).toEqual([uncertain]);
  });

  test.each(["kill-timeout", "already-exited"] as const)(
    "retains ownership when process-tree cleanup returns %s",
    async (terminationResult) => {
      tempHome = await mkdtemp(path.join(tmpdir(), "openkals-managed-processes-"));
      const terminatedPids: number[] = [];
      const registry = createManagedProcessRegistry({
        openkalsHome: tempHome,
        processTable: new FakeProcessTable([
          { pid: 4106, commandLine: "opencode serve --port 4106", startedAt: "original-start" },
        ]),
        terminateProcess: async (target) => {
          terminatedPids.push(target.pid!);
          return terminationResult;
        },
        logger: createTestLogger(),
      });
      const record = await registry.record({
        owner: { provider: "opencode", kind: "helper-server" },
        pid: 4106,
        command: "opencode",
        args: ["serve", "--port", "4106"],
      });

      expect(await registry.reapStale()).toEqual({
        checked: 1,
        dead: 0,
        mismatched: 0,
        removed: 0,
        terminated: 0,
        errors: [
          {
            id: record.id,
            message:
              "Managed helper process-tree cleanup is unconfirmed; ownership record retained.",
          },
        ],
      });
      expect(terminatedPids).toEqual([4106]);
      expect(await registry.list()).toEqual([{ ...record, cleanup: { status: "unconfirmed" } }]);
    },
  );

  test("reaps a validated leftover helper process and deletes its record", async () => {
    tempHome = await mkdtemp(path.join(tmpdir(), "openkals-managed-processes-"));
    const processTable = new FakeProcessTable([
      {
        pid: 4101,
        commandLine: "opencode serve --port 4101",
        startedAt: "process-start-token",
      },
    ]);
    const terminator = new FakeProcessTerminator();
    const registry = createManagedProcessRegistry({
      openkalsHome: tempHome,
      processTable,
      terminateProcess: terminator.terminate,
      logger: createTestLogger(),
    });
    await registry.record({
      owner: { provider: "opencode", kind: "helper-server" },
      pid: 4101,
      command: "opencode",
      args: ["serve", "--port", "4101"],
      metadata: { port: 4101 },
    });

    const restartedRegistry = createManagedProcessRegistry({
      openkalsHome: tempHome,
      processTable,
      terminateProcess: terminator.terminate,
      logger: createTestLogger(),
    });
    const result = await restartedRegistry.reapStale();

    expect(result).toEqual({
      checked: 1,
      dead: 0,
      mismatched: 0,
      removed: 1,
      terminated: 1,
      errors: [],
    });
    expect(terminator.terminatedPids).toEqual([4101]);
    expect(await restartedRegistry.list()).toEqual([]);
  });

  test("deletes a dead helper process record without terminating a PID", async () => {
    tempHome = await mkdtemp(path.join(tmpdir(), "openkals-managed-processes-"));
    const processTable = new FakeProcessTable([
      {
        pid: 4102,
        commandLine: "opencode serve --port 4102",
        startedAt: "process-start-token",
      },
    ]);
    const terminator = new FakeProcessTerminator();
    const registry = createManagedProcessRegistry({
      openkalsHome: tempHome,
      processTable,
      terminateProcess: terminator.terminate,
      logger: createTestLogger(),
    });
    await registry.record({
      owner: { provider: "opencode", kind: "helper-server" },
      pid: 4102,
      command: "opencode",
      args: ["serve", "--port", "4102"],
      metadata: { port: 4102 },
    });

    const restartedRegistry = createManagedProcessRegistry({
      openkalsHome: tempHome,
      processTable: new FakeProcessTable([]),
      terminateProcess: terminator.terminate,
      logger: createTestLogger(),
    });
    const result = await restartedRegistry.reapStale();

    expect(result).toEqual({
      checked: 1,
      dead: 1,
      mismatched: 0,
      removed: 1,
      terminated: 0,
      errors: [],
    });
    expect(terminator.terminatedPids).toEqual([]);
    expect(await restartedRegistry.list()).toEqual([]);
  });

  test("removes a reused PID record without terminating the new process", async () => {
    tempHome = await mkdtemp(path.join(tmpdir(), "openkals-managed-processes-"));
    const terminator = new FakeProcessTerminator();
    const registry = createManagedProcessRegistry({
      openkalsHome: tempHome,
      processTable: new FakeProcessTable([
        {
          pid: 4103,
          commandLine: "opencode serve --port 4103",
          startedAt: "original-start-token",
        },
      ]),
      terminateProcess: terminator.terminate,
      logger: createTestLogger(),
    });
    await registry.record({
      owner: { provider: "opencode", kind: "helper-server" },
      pid: 4103,
      command: "opencode",
      args: ["serve", "--port", "4103"],
      metadata: { port: 4103 },
    });

    const restartedRegistry = createManagedProcessRegistry({
      openkalsHome: tempHome,
      processTable: new FakeProcessTable([
        {
          pid: 4103,
          commandLine: "opencode serve --port 4103",
          startedAt: "new-process-start-token",
        },
      ]),
      terminateProcess: terminator.terminate,
      logger: createTestLogger(),
    });
    const result = await restartedRegistry.reapStale();

    expect(result).toEqual({
      checked: 1,
      dead: 0,
      mismatched: 1,
      removed: 1,
      terminated: 0,
      errors: [],
    });
    expect(terminator.terminatedPids).toEqual([]);
    expect(await restartedRegistry.list()).toEqual([]);
  });

  test("keeps a helper record when inspection fails instead of orphaning a live process", async () => {
    tempHome = await mkdtemp(path.join(tmpdir(), "openkals-managed-processes-"));
    const terminator = new FakeProcessTerminator();
    const registry = createManagedProcessRegistry({
      openkalsHome: tempHome,
      processTable: new FakeProcessTable([
        { pid: 4104, commandLine: "opencode serve --port 4104", startedAt: "process-start-token" },
      ]),
      terminateProcess: terminator.terminate,
      logger: createTestLogger(),
    });
    await registry.record({
      owner: { provider: "opencode", kind: "helper-server" },
      pid: 4104,
      command: "opencode",
      args: ["serve", "--port", "4104"],
      metadata: { port: 4104 },
    });

    const restartedRegistry = createManagedProcessRegistry({
      openkalsHome: tempHome,
      processTable: new FakeProcessTable([], [4104]),
      terminateProcess: terminator.terminate,
      logger: createTestLogger(),
    });
    const result = await restartedRegistry.reapStale();

    expect(result).toMatchObject({
      checked: 1,
      dead: 0,
      mismatched: 0,
      removed: 0,
      terminated: 0,
    });
    expect(result.errors).toEqual([{ id: expect.any(String), message: "inspection failed" }]);
    expect(terminator.terminatedPids).toEqual([]);
    expect(await restartedRegistry.list()).toHaveLength(1);
  });

  test("does not terminate a reused PID whose command line only mentions the tokens", async () => {
    tempHome = await mkdtemp(path.join(tmpdir(), "openkals-managed-processes-"));
    const terminator = new FakeProcessTerminator();
    const registry = createManagedProcessRegistry({
      openkalsHome: tempHome,
      processTable: new FakeProcessTable([], [4105]),
      terminateProcess: terminator.terminate,
      logger: createTestLogger(),
    });
    await registry.record({
      owner: { provider: "opencode", kind: "helper-server" },
      pid: 4105,
      command: "opencode",
      args: ["serve", "--port", "4105"],
      metadata: { port: 4105 },
    });

    const restartedRegistry = createManagedProcessRegistry({
      openkalsHome: tempHome,
      processTable: new FakeProcessTable([
        {
          pid: 4105,
          commandLine: "node /tmp/serve.js --port 4105 # opencode helper",
          startedAt: null,
        },
      ]),
      terminateProcess: terminator.terminate,
      logger: createTestLogger(),
    });
    const result = await restartedRegistry.reapStale();

    expect(result).toEqual({
      checked: 1,
      dead: 0,
      mismatched: 1,
      removed: 1,
      terminated: 0,
      errors: [],
    });
    expect(terminator.terminatedPids).toEqual([]);
    expect(await restartedRegistry.list()).toEqual([]);
  });
});

describe("managed process termination", () => {
  test("stops as soon as a terminated process exits instead of escalating to SIGKILL", async () => {
    const child = spawnProcess(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore",
    });
    const pid = child.pid;
    if (!pid) {
      throw new Error("Failed to spawn test process");
    }

    let forced = false;
    const result = await terminateWithTreeKill(createPidTarget(pid), {
      gracefulTimeoutMs: 2_000,
      forceTimeoutMs: 1_000,
      onForceSignal: () => {
        forced = true;
      },
    });

    expect(result).toBe("terminated");
    expect(forced).toBe(false);
  });
});

describe("system managed process table", () => {
  test.each([
    { code: 1, stdout: "", stderr: "operation not permitted" },
    { code: 1, stdout: "truncated identity", stderr: "" },
    { code: 2, stdout: "", stderr: "" },
  ])("keeps POSIX inspection failures uncertain: %j", async (failure) => {
    const error = Object.assign(new Error("ps failed"), failure);
    const processTable = createSystemManagedProcessTable({
      platform: "darwin",
      commandRunner: {
        async exec() {
          throw error;
        },
      },
    });
    expect(await processTable.inspect(4101)).toEqual({ status: "error", error });
  });

  test("treats only an empty POSIX no-match response as absent", async () => {
    const processTable = createSystemManagedProcessTable({
      platform: "darwin",
      commandRunner: {
        async exec() {
          throw Object.assign(new Error("no matching pid"), { code: 1, stdout: "", stderr: "" });
        },
      },
    });
    expect(await processTable.inspect(4101)).toEqual({ status: "not-found" });
  });

  test("reads POSIX process identity from ps", async () => {
    const commandRunner = new FakeCommandRunner([
      {
        stdout: "Sat Jun 20 10:30:40 2026 opencode serve --port 4101\n",
        stderr: "",
      },
    ]);
    const processTable = createSystemManagedProcessTable({
      platform: "darwin",
      commandRunner,
    });

    const inspection = await processTable.inspect(4101);

    expect(inspection).toEqual({
      status: "alive",
      snapshot: {
        pid: 4101,
        commandLine: "opencode serve --port 4101",
        startedAt: "Sat Jun 20 10:30:40 2026",
      },
    });
    expect(commandRunner.commands).toEqual([
      {
        command: "ps",
        args: ["-ww", "-p", "4101", "-o", "lstart=", "-o", "command="],
      },
    ]);
  });

  test("reads Windows process identity from PowerShell", async () => {
    const commandRunner = new FakeCommandRunner([
      {
        stdout: JSON.stringify({
          ProcessId: 4101,
          CommandLine: "C:\\opencode.exe serve --port 4101",
          CreationDate: "20260620103040.000000+000",
        }),
        stderr: "",
      },
    ]);
    const processTable = createSystemManagedProcessTable({
      platform: "win32",
      commandRunner,
    });

    const inspection = await processTable.inspect(4101);

    expect(inspection).toEqual({
      status: "alive",
      snapshot: {
        pid: 4101,
        commandLine: "C:\\opencode.exe serve --port 4101",
        startedAt: "20260620103040.000000+000",
      },
    });
    expect(commandRunner.commands).toEqual([
      {
        command: "powershell.exe",
        args: [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "$process = Get-CimInstance Win32_Process -Filter 'ProcessId = 4101'; if ($process) { $process | Select-Object ProcessId,CommandLine,CreationDate | ConvertTo-Json -Compress }",
        ],
      },
    ]);
  });
});

class FakeProcessTable implements ManagedProcessTable {
  private readonly snapshots: Map<number, ManagedProcessSnapshot>;
  private readonly errorPids: Set<number>;

  constructor(snapshots: ManagedProcessSnapshot[], errorPids: number[] = []) {
    this.snapshots = new Map(snapshots.map((snapshot) => [snapshot.pid, snapshot]));
    this.errorPids = new Set(errorPids);
  }

  async inspect(pid: number): Promise<ManagedProcessInspection> {
    if (this.errorPids.has(pid)) {
      return { status: "error", error: new Error("inspection failed") };
    }
    const snapshot = this.snapshots.get(pid);
    return snapshot ? { status: "alive", snapshot } : { status: "not-found" };
  }
}

class FakeProcessTerminator {
  readonly terminatedPids: number[] = [];

  readonly terminate: ProcessTerminator = async (target: TreeKillTarget) => {
    this.terminatedPids.push(target.pid ?? -1);
    return "terminated";
  };
}

class FakeCommandRunner implements ManagedProcessCommandRunner {
  readonly commands: Array<{ command: string; args: string[] }> = [];
  private readonly responses: Array<{ stdout: string; stderr: string }>;

  constructor(responses: Array<{ stdout: string; stderr: string }>) {
    this.responses = [...responses];
  }

  async exec(command: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
    this.commands.push({ command, args });
    const response = this.responses.shift();
    if (!response) {
      throw new Error("No fake process-table command response available");
    }
    return response;
  }
}
