import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import type { AgentSession, AgentStreamEvent } from "../../agent-sdk-types.js";
import { PiRpcAgentClient } from "./agent.js";
import { PiCliRuntime } from "./cli-runtime.js";
import type { ObservedProcessTree } from "../../../../utils/tree-kill.js";

// Controlled vendor RPCs drive the real transport; this fixture never calls a model.
const SOURCE = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const cwd = process.cwd();
const sessionFile = path.join(cwd, 'session.jsonl');
fs.writeFileSync(sessionFile, JSON.stringify({type:'session',version:3,id:'pi-owned-fixture',cwd})+'\n');
const writer = require('node:child_process').spawn(process.execPath, ['-e',
  "process.on('SIGTERM',()=>{});require('node:fs').writeFileSync(process.argv[1],String(process.pid));setInterval(()=>{},1000);",
  path.join(cwd,'worker.pid')], {detached:true,stdio:'ignore'});
writer.unref();
const state = {sessionId:'pi-owned-fixture',sessionFile,model:{provider:'fixture',id:'cheap',name:'Controlled fixture'},thinkingLevel:'off',isStreaming:false,isCompacting:false,autoCompactionEnabled:false,messageCount:0,pendingMessageCount:0};
process.stdin.on('end', () => process.exit(0));
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const command = JSON.parse(line);
  let data = null;
  if(command.type==='get_state') data = state;
  if(command.type==='get_session_stats') data = {tokens:{input:0,output:0},cost:0};
  if(command.type==='get_messages') data = {messages:[]};
  if(command.type==='get_commands') data = {commands:[]};
  process.stdout.write(JSON.stringify({type:'response',id:command.id,command:command.type,success:true,data})+'\n');
  if(command.type==='prompt') {
    process.stdout.write(JSON.stringify({type:'agent_start'})+'\n');
    process.stdout.write(JSON.stringify({type:'turn_start'})+'\n');
  }
});
setInterval(()=>{},1000);
`;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test.runIf(process.platform !== "win32").each(["idle", "active"] as const)(
  "automatically stops an observed detached Pi worker after its %s owner exits",
  async (phase) => {
    const cwd = await mkdtemp(path.join(tmpdir(), "openkals-pi-observed-exit-"));
    const logger = createTestLogger();
    const spawned: ChildProcessWithoutNullStreams[] = [];
    const extensionFiles: string[] = [];
    const runtime = new PiCliRuntime({
      logger,
      command: [process.execPath, "-e", SOURCE, "--"],
      spawnProcess(launch) {
        const child = spawn(launch.argv[0], launch.argv.slice(1), {
          cwd: launch.cwd,
          env: { ...process.env, ...launch.env },
          stdio: "pipe",
        });
        spawned.push(child);
        extensionFiles.push(...(launch.extensionPaths ?? []));
        return child;
      },
    });
    const client = new PiRpcAgentClient({ logger, runtime });
    const unrelated = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      cwd,
      stdio: "ignore",
    });
    let session: AgentSession | undefined;
    let workerPid: number | undefined;
    try {
      session = await client.createSession({ provider: "pi", cwd, model: "fixture/cheap" });
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));
      await vi.waitFor(
        async () => {
          workerPid = Number(await readFile(path.join(cwd, "worker.pid"), "utf8"));
          expect(alive(workerPid)).toBe(true);
          const observed = session!.describePersistence()?.metadata?.runtimeObservedProcessTree as
            | ObservedProcessTree
            | undefined;
          expect(observed?.processes.some((row) => row.pid === workerPid)).toBe(true);
        },
        { timeout: 5_000 },
      );
      if (phase === "active") {
        await session.startTurn("Controlled local worker fixture");
        await vi.waitFor(() =>
          expect(events.some((event) => event.type === "turn_started")).toBe(true),
        );
      }
      const owner = spawned[0]!;
      const exited = once(owner, "exit");
      owner.kill("SIGKILL");
      await exited;
      await vi.waitFor(() => expect(alive(workerPid!)).toBe(false), { timeout: 5_000 });
      expect(alive(unrelated.pid!)).toBe(true);
      const handle = JSON.parse(JSON.stringify(session.describePersistence()));
      expect(handle.metadata.runtimeCleanupUnconfirmed).toBe(true);
      expect(events.filter((event) => event.type === "turn_failed")).toHaveLength(1);
      await expect(
        client.resumeSession(handle, { model: "fixture/another-cheap-model" }),
      ).rejects.toThrow(/Pi tool cleanup is unconfirmed/);
      expect(spawned).toHaveLength(1);
    } finally {
      await session?.close().catch(() => undefined);
      for (const owner of spawned) {
        if (owner.exitCode === null && owner.signalCode === null) {
          const exited = once(owner, "exit");
          owner.kill("SIGKILL");
          await exited;
        }
      }
      const unrelatedExit = once(unrelated, "exit");
      unrelated.kill("SIGKILL");
      await unrelatedExit;
      if (workerPid && alive(workerPid)) process.kill(workerPid, "SIGKILL");
      if (workerPid) await vi.waitFor(() => expect(alive(workerPid!)).toBe(false));
      // Only the first-party extensions made for these controlled fixtures.
      for (const file of extensionFiles)
        await rm(path.dirname(file), { recursive: true, force: true });
      await rm(cwd, { recursive: true, force: true });
    }
  },
  15_000,
);

test.runIf(process.platform !== "win32")(
  "stops a detached Pi worker before close releases its session for reuse",
  async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "openkals-pi-owned-close-"));
    const logger = createTestLogger();
    const runtime = new PiCliRuntime({
      logger,
      command: [process.execPath, "-e", SOURCE, "--"],
    });
    const client = new PiRpcAgentClient({ logger, runtime });
    let session: AgentSession | undefined;
    let workerPid: number | undefined;
    try {
      session = await client.createSession({ provider: "pi", cwd, model: "fixture/cheap" });
      await vi.waitFor(async () => {
        workerPid = Number(await readFile(path.join(cwd, "worker.pid"), "utf8"));
        expect(alive(workerPid)).toBe(true);
      });
      await session.close();
      expect(alive(workerPid!)).toBe(false);
      expect(session.describePersistence()?.metadata?.runtimeCleanupUnconfirmed).toBeUndefined();
      const handle = session.describePersistence()!;
      const retiredWorker = workerPid!;
      session = await client.resumeSession(handle);
      await vi.waitFor(async () => {
        workerPid = Number(await readFile(path.join(cwd, "worker.pid"), "utf8"));
        expect(workerPid).not.toBe(retiredWorker);
        expect(alive(workerPid)).toBe(true);
      });
      expect(alive(retiredWorker)).toBe(false);
      expect((await session.getRuntimeInfo()).model).toBe("fixture/cheap");
      await session.close();
      expect(alive(workerPid!)).toBe(false);
    } finally {
      await session?.close().catch(() => undefined);
      if (workerPid && alive(workerPid)) process.kill(workerPid, "SIGKILL");
      if (workerPid) await vi.waitFor(() => expect(alive(workerPid!)).toBe(false));
      await rm(cwd, { recursive: true, force: true });
    }
  },
  15_000,
);

test.runIf(process.platform !== "win32").each(["idle", "active"] as const)(
  "retains the surviving Pi worker's ownership after an %s owner exits",
  async (phase) => {
    const cwd = await mkdtemp(path.join(tmpdir(), "openkals-pi-owned-exit-"));
    const logger = createTestLogger();
    const spawned: ChildProcessWithoutNullStreams[] = [];
    const runtime = new PiCliRuntime({
      logger,
      command: [process.execPath, "-e", SOURCE, "--"],
      spawnProcess(launch) {
        const child = spawn(launch.argv[0], launch.argv.slice(1), {
          cwd: launch.cwd,
          env: { ...process.env, ...launch.env },
          stdio: "pipe",
        });
        spawned.push(child);
        return child;
      },
    });
    const client = new PiRpcAgentClient({ logger, runtime });
    let session: AgentSession | undefined;
    let workerPid: number | undefined;
    try {
      session = await client.createSession({ provider: "pi", cwd, model: "fixture/cheap" });
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));
      await vi.waitFor(async () => {
        workerPid = Number(await readFile(path.join(cwd, "worker.pid"), "utf8"));
        expect(alive(workerPid)).toBe(true);
      });
      if (phase === "active") {
        await session.startTurn("Run the controlled local worker fixture");
        await vi.waitFor(() =>
          expect(events.some((event) => event.type === "turn_started")).toBe(true),
        );
      }
      expect(spawned).toHaveLength(1);
      const owner = spawned[0]!;
      const exited = once(owner, "exit");
      owner.kill("SIGKILL");
      await exited;
      expect(alive(workerPid!)).toBe(true);
      const handle = JSON.parse(JSON.stringify(session.describePersistence()));
      expect(handle.metadata?.runtimeCleanupUnconfirmed).toBe(true);
      expect(events.filter((event) => event.type === "turn_failed")).toHaveLength(1);
      await expect(session.startTurn("Retry must not reach the dead runtime")).rejects.toThrow(
        /Pi tool cleanup is unconfirmed/,
      );
      await expect(client.resumeSession(handle)).rejects.toThrow(/Pi tool cleanup is unconfirmed/);
      await expect(
        client.resumeSession(handle, { model: "fixture/another-cheap-model" }),
      ).rejects.toThrow(/Pi tool cleanup is unconfirmed/);
      expect(spawned).toHaveLength(1);
      await expect(session.close()).rejects.toThrow(/Pi tool cleanup is unconfirmed/);
      expect(session.describePersistence()?.metadata?.runtimeCleanupUnconfirmed).toBe(true);
      expect(alive(workerPid!)).toBe(true);
    } finally {
      await session?.close().catch(() => undefined);
      for (const owner of spawned) {
        if (owner.exitCode === null && owner.signalCode === null) {
          const exited = once(owner, "exit");
          owner.kill("SIGKILL");
          await exited;
        }
      }
      if (workerPid && alive(workerPid)) process.kill(workerPid, "SIGKILL");
      if (workerPid) await vi.waitFor(() => expect(alive(workerPid!)).toBe(false));
      await rm(cwd, { recursive: true, force: true });
    }
  },
);
