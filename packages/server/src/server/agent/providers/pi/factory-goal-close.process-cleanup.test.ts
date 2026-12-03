import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import type { AgentSession, AgentStreamEvent } from "../../agent-sdk-types.js";
import { PiRpcAgentClient } from "./agent.js";
import { PiCliRuntime } from "./cli-runtime.js";
import type { PiFactorySessionGoal } from "./options.js";
import { FileAgentTimelineStore } from "../../file-agent-timeline-store.js";
import { AgentManager } from "../../agent-manager.js";
import { AgentStorage } from "../../agent-storage.js";
import { FactoryPiReservations } from "../../factory-pi-reservations.js";
import { createFactoryWorkAuthorityRegistry } from "../../factory-work-authority.js";

// Controlled vendor replies exercise the real native transport and teardown.
// Compatibility discovery is injected; no installed Pi or model is invoked.
const SOURCE = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const goal = JSON.parse(process.env.PI_CLOSE_FIXTURE_GOAL);
const sessionFile = process.env.PI_CLOSE_FIXTURE_SESSION_FILE;
const sessionId = process.env.PI_CLOSE_FIXTURE_SESSION_ID;
fs.writeFileSync(sessionFile, JSON.stringify({type:'session',version:3,id:sessionId,cwd:process.cwd()})+'\n');
const writer = require('node:child_process').spawn(process.execPath, ['-e',
  "process.on('SIGTERM',()=>{});require('node:fs').writeFileSync(process.argv[1],String(process.pid));setInterval(()=>{},1000);",
  path.join(process.cwd(),'worker.pid')], {detached:true,stdio:'ignore'});
writer.unref();
const state = {sessionId,sessionFile,model:{provider:'fixture',id:'cheap',name:'Controlled fixture'},thinkingLevel:'off',isStreaming:false,isCompacting:false,autoCompactionEnabled:false,messageCount:0,pendingMessageCount:0};
const goalStateFile = path.join(process.cwd(),'goal-state.json');
let goalState = fs.existsSync(goalStateFile) ? JSON.parse(fs.readFileSync(goalStateFile,'utf8')) : {status:'active',revision:0};
const emit = value => process.stdout.write(JSON.stringify(value)+'\n');
process.stdin.on('end', () => process.exit(0));
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const command = JSON.parse(line);
  let data = null;
  let control;
  if(command.type==='get_state') data = state;
  if(command.type==='get_session_stats') data = {tokens:{input:0,output:0},cost:0};
  if(command.type==='get_messages') data = {messages:[]};
  if(command.type==='get_commands') data = {commands:[{name:'openkals_factory_goal_v1',source:'extension',sourceInfo:{path:process.env.PI_CLOSE_FIXTURE_EXTENSION}}]};
  if(command.type==='prompt') {
    const prefix = '/openkals_factory_goal_v1 ';
    if(command.message.startsWith(prefix)) control = JSON.parse(Buffer.from(command.message.slice(prefix.length),'base64url').toString('utf8'));
    data = {agentInvoked:!control};
  }
  emit({type:'response',id:command.id,command:command.type,success:true,data});
  if(control?.transition) { goalState={status:control.transition.status,revision:control.transition.expectedRevision+1};fs.writeFileSync(goalStateFile,JSON.stringify(goalState)); }
  if(control) emit({type:'extension_ui_request',id:control.requestId,method:'notify',message:'OPENKALS_COMMAND_RESULT '+JSON.stringify({requestId:control.requestId,ok:true,result:{version:1,goalId:goal.goalId,generation:goal.generation,objectiveDigest:goal.objectiveDigest,sessionId,...goalState,visibility:'branch-visible'}})});
  else if(command.type==='prompt') {
    state.isStreaming=true;
    emit({type:'agent_start'});
    emit({type:'turn_start'});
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

function nativeClient(spawned: ChildProcessWithoutNullStreams[], extensionFiles: string[]) {
  const logger = createTestLogger();
  const runtime = new PiCliRuntime({
    logger,
    command: ["pi"],
    resolveFactoryPi: async () => process.execPath,
    readFactoryPiVersion: async () => "1.4.0",
    spawnProcess(launch) {
      const extension = launch.extensionPaths!.find((file) => file.endsWith("/factory-goal.mjs"))!;
      const goal = /^const expected = (.+);$/m.exec(readFileSync(extension, "utf8"))![1]!;
      const arg = (flag: string) => launch.argv[launch.argv.indexOf(flag) + 1]!;
      const sessionFile = launch.session ?? path.join(arg("--session-dir"), "session.jsonl");
      const sessionId = launch.session
        ? JSON.parse(readFileSync(sessionFile, "utf8").split("\n")[0]!).id
        : arg("--session-id");
      extensionFiles.push(...launch.extensionPaths!);
      const child = spawn(process.execPath, ["-e", SOURCE, "--"], {
        cwd: launch.cwd,
        env: {
          ...process.env,
          ...launch.env,
          PI_CLOSE_FIXTURE_GOAL: goal,
          PI_CLOSE_FIXTURE_SESSION_FILE: sessionFile,
          PI_CLOSE_FIXTURE_SESSION_ID: sessionId,
          PI_CLOSE_FIXTURE_EXTENSION: extension,
        },
        stdio: "pipe",
      });
      spawned.push(child);
      return child;
    },
  });
  return { client: new PiRpcAgentClient({ logger, runtime }), logger };
}

async function cleanupNativeWorkers(
  spawned: ChildProcessWithoutNullStreams[],
  workers: number[],
): Promise<void> {
  for (const child of spawned) {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
    }
  }
  for (const pid of workers) if (alive(pid)) process.kill(pid, "SIGKILL");
  await vi.waitFor(() => expect(workers.map(alive)).toEqual(workers.map(() => false)));
}

test.runIf(process.platform !== "win32")(
  "a shutdown during managed Pi work grants no idle recovery receipt",
  async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "openkals-managed-pi-active-close-"));
    const spawned: ChildProcessWithoutNullStreams[] = [];
    const extensionFiles: string[] = [];
    const workers: number[] = [];
    const { client, logger } = nativeClient(spawned, extensionFiles);
    const storage = new AgentStorage(path.join(cwd, "agents"), logger);
    const authorities = createFactoryWorkAuthorityRegistry();
    const owner = authorities.issuer.issue("plugin:software-factory");
    const managers = [0, 1].map(
      () =>
        new AgentManager({
          clients: { pi: client },
          registry: storage,
          logger,
          factoryWorkAuthorityVerifier: authorities.verifier,
          factoryPiReservations: new FactoryPiReservations(cwd),
          providerDefinitions: { pi: { enabled: true, validateOptions: (options) => options } },
        }),
    );
    const objective = "Controlled active close test";
    const goal: PiFactorySessionGoal = {
      version: 1,
      scope: "station",
      factoryId: "factory-active",
      stationId: "station-active",
      goalId: "goal-active",
      generation: 1,
      objective,
      objectiveDigest: createHash("sha256").update(objective).digest("hex"),
    };
    let agentId: string | undefined;
    try {
      const first = await managers[0]!.createAgent(
        {
          provider: "pi",
          cwd,
          model: "fixture/cheap",
          providerOptions: {
            factorySessionGoal: goal,
            factorySessionAttempt: { version: 1, attemptId: "active-attempt" },
            factoryGoalOwner: "plugin:software-factory",
          },
        },
        undefined,
        {
          workspaceId: "workspace-active",
          factoryGoalOwner: "plugin:software-factory",
          factoryWorkAuthority: owner.authority,
          labels: {
            "openkals.factory.id": goal.factoryId,
            "openkals.factory.station": goal.stationId,
            "openkals.factory.generation": "1",
          },
        },
      );
      agentId = first.id;
      await vi.waitFor(async () => {
        workers[0] = Number(await readFile(path.join(cwd, "worker.pid"), "utf8"));
        expect(alive(workers[0]!)).toBe(true);
      });
      await managers[0]!.startFactoryGoalTurn(
        first.id,
        {
          dispatchId: "active-dispatch",
          goalId: goal.goalId,
          generation: 1,
          expectedRevision: 0,
          prompt: "Controlled fixture, no model calls",
        },
        owner.authority,
      );
      expect(managers[0]!.getAgent(first.id)?.lifecycle).toBe("running");
      managers[0]!.prepareForShutdown();
      await managers[0]!.closeAgent(first.id);
      expect(alive(workers[0]!)).toBe(false);
      await storage.flush();
      expect(
        (await storage.get(first.id))?.persistence?.metadata?.runtimeIdleCloseVerified,
      ).toBeUndefined();
      await expect(managers[1]!.getFactorySessionGoal(first.id, owner.authority)).rejects.toThrow(
        /not recorded/,
      );
      expect(spawned).toHaveLength(1);
    } finally {
      for (const manager of managers) {
        manager.prepareForShutdown();
        if (agentId && manager.getAgent(agentId)) {
          try {
            await manager.closeAgent(agentId);
          } catch {
            /* Clean up exact fixture workers. */
          }
        }
        await manager.flush();
      }
      await cleanupNativeWorkers(spawned, workers);
      await storage.flush();
      for (const file of extensionFiles)
        await rm(path.dirname(file), { recursive: true, force: true });
      await rm(cwd, { recursive: true, force: true });
    }
  },
  15_000,
);

test.runIf(process.platform !== "win32").each(["idle", "active"] as const)(
  "verified managed Pi shutdown stops its %s worker before same-model resume",
  async (phase) => {
    const cwd = await mkdtemp(path.join(tmpdir(), "openkals-managed-pi-close-"));
    const sessionDir = path.join(cwd, "sessions");
    await mkdir(sessionDir);
    const objective = "Controlled local shutdown test";
    const goal: PiFactorySessionGoal = {
      version: 1,
      scope: "station",
      factoryId: "fixture-factory",
      stationId: "fixture-station",
      goalId: "fixture-goal",
      generation: 1,
      objective,
      objectiveDigest: createHash("sha256").update(objective).digest("hex"),
    };
    const factorySessionToken = Object.freeze({});
    const launchContext = {
      factorySessionToken,
      factorySessionReservation: { sessionDir, sessionId: "managed-close-fixture" },
    };
    const spawned: ChildProcessWithoutNullStreams[] = [];
    const extensionFiles: string[] = [];
    const { client } = nativeClient(spawned, extensionFiles);
    let session: AgentSession | undefined;
    let workerPid: number | undefined;
    try {
      session = await client.createSession(
        {
          provider: "pi",
          cwd,
          model: "fixture/cheap",
          providerOptions: { factorySessionGoal: goal },
        },
        launchContext,
      );
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));
      await vi.waitFor(async () => {
        workerPid = Number(await readFile(path.join(cwd, "worker.pid"), "utf8"));
        expect(alive(workerPid)).toBe(true);
      });
      if (phase === "active") {
        await session.startTurn("Controlled fixture only", { factorySessionToken });
        await vi.waitFor(() =>
          expect(events.some((event) => event.type === "turn_started")).toBe(true),
        );
      }
      const closeResult = await session.close(factorySessionToken).then(
        () => "closed",
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
      expect({
        closeResult,
        ownerAlive: alive(spawned[0]!.pid!),
        workerAlive: alive(workerPid!),
      }).toEqual({
        closeResult: "closed",
        ownerAlive: false,
        workerAlive: false,
      });
      expect(events.filter((event) => event.type === "turn_failed")).toHaveLength(0);
      expect(extensionFiles.map(existsSync)).toEqual([false, false]);
      const handle = session.describePersistence()!;
      expect(handle.metadata?.runtimeCleanupUnconfirmed).toBeUndefined();
      expect(handle.metadata?.factorySessionGoal).toEqual(goal);
      const retiredWorker = workerPid!;
      session = await client.resumeSession(handle, undefined, launchContext);
      await vi.waitFor(async () => {
        workerPid = Number(await readFile(path.join(cwd, "worker.pid"), "utf8"));
        expect(workerPid).not.toBe(retiredWorker);
        expect(alive(workerPid)).toBe(true);
      });
      expect(alive(retiredWorker)).toBe(false);
      expect((await session.getRuntimeInfo()).model).toBe("fixture/cheap");
      await session.close(factorySessionToken);
      expect(alive(workerPid!)).toBe(false);
      expect(extensionFiles.map(existsSync)).toEqual([false, false, false, false]);
    } finally {
      await session?.close(factorySessionToken).catch(() => undefined);
      for (const child of spawned) {
        if (child.exitCode === null && child.signalCode === null) {
          const exited = once(child, "exit");
          child.kill("SIGKILL");
          await exited;
        }
      }
      if (workerPid && alive(workerPid)) process.kill(workerPid, "SIGKILL");
      if (workerPid) await vi.waitFor(() => expect(alive(workerPid!)).toBe(false));
      for (const file of extensionFiles)
        await rm(path.dirname(file), { recursive: true, force: true });
      await rm(cwd, { recursive: true, force: true });
    }
  },
  15_000,
);

test.runIf(process.platform !== "win32")(
  "controlled daemon shutdown releases a managed Pi station before the next generation",
  async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "openkals-managed-pi-archive-"));
    const spawned: ChildProcessWithoutNullStreams[] = [];
    const extensionFiles: string[] = [];
    const workers: number[] = [];
    const agentIds: string[] = [];
    const { client, logger } = nativeClient(spawned, extensionFiles);
    const storagePath = path.join(cwd, "agents");
    const storage = new AgentStorage(storagePath, logger);
    const authorities = createFactoryWorkAuthorityRegistry();
    const owner = authorities.issuer.issue("plugin:software-factory");
    const manager = new AgentManager({
      clients: { pi: client },
      registry: storage,
      logger,
      factoryWorkAuthorityVerifier: authorities.verifier,
      factoryPiReservations: new FactoryPiReservations(cwd),
      providerDefinitions: { pi: { enabled: true, validateOptions: (options) => options } },
    });
    const objective = "Controlled station shutdown test";
    const restarted = new AgentManager({
      clients: { pi: client },
      registry: storage,
      logger,
      factoryWorkAuthorityVerifier: authorities.verifier,
      factoryPiReservations: new FactoryPiReservations(cwd),
      providerDefinitions: { pi: { enabled: true, validateOptions: (options) => options } },
    });
    const create = (targetManager: AgentManager, generation: number) =>
      targetManager.createAgent(
        {
          provider: "pi",
          cwd,
          model: "fixture/cheap",
          providerOptions: {
            factorySessionGoal: {
              version: 1,
              scope: "station",
              factoryId: "fixture-factory",
              stationId: "fixture-station",
              goalId: "fixture-goal",
              generation,
              objective,
              objectiveDigest: createHash("sha256").update(objective).digest("hex"),
            },
            factorySessionAttempt: { version: 1, attemptId: `attempt-${generation}` },
            factoryGoalOwner: "plugin:software-factory",
          },
        },
        undefined,
        {
          workspaceId: "fixture-workspace",
          factoryGoalOwner: "plugin:software-factory",
          factoryWorkAuthority: owner.authority,
          labels: {
            "openkals.factory.id": "fixture-factory",
            "openkals.factory.station": "fixture-station",
            "openkals.factory.generation": String(generation),
          },
        },
      );
    try {
      const first = await create(manager, 1);
      agentIds.push(first.id);
      await vi.waitFor(async () => {
        const pid = Number(await readFile(path.join(cwd, "worker.pid"), "utf8"));
        expect(alive(pid)).toBe(true);
        workers[0] = pid;
      });
      await expect(manager.archiveAgent(first.id)).rejects.toThrow(/owning plugin/);
      manager.prepareForShutdown();
      await manager.closeAgent(first.id);
      expect(alive(workers[0]!)).toBe(false);
      expect(alive(spawned[0]!.pid!)).toBe(false);
      expect(manager.getAgent(first.id)).toBeNull();
      await manager.flush();
      await storage.flush();
      const record = await new AgentStorage(storagePath, logger).get(first.id);
      expect(record?.lastStatus).toBe("closed");
      expect(record?.archivedAt).toBeUndefined();
      expect(record?.persistence?.metadata?.runtimeCleanupUnconfirmed).toBeUndefined();
      expect(record?.config.model).toBe("fixture/cheap");
      expect(extensionFiles.map(existsSync)).toEqual([false, false]);
      const second = await create(restarted, 2);
      agentIds.push(second.id);
      await vi.waitFor(async () => {
        const pid = Number(await readFile(path.join(cwd, "worker.pid"), "utf8"));
        expect(pid).not.toBe(workers[0]);
        expect(alive(pid)).toBe(true);
        workers[1] = pid;
      });
      expect(second.id).not.toBe(first.id);
      expect(second.config.model).toBe("fixture/cheap");
      expect(second.persistence?.metadata?.factorySessionGoal).toMatchObject({ generation: 2 });
      restarted.prepareForShutdown();
      await restarted.closeAgent(second.id);
      expect(workers.map(alive)).toEqual([false, false]);
    } finally {
      manager.prepareForShutdown();
      restarted.prepareForShutdown();
      for (const id of agentIds) {
        for (const cleanupManager of [manager, restarted]) {
          if (!cleanupManager.getAgent(id)) continue;
          try {
            await cleanupManager.closeAgent(id);
          } catch {
            /* Clean up exact fixture PIDs below. */
          }
        }
      }
      for (const child of spawned) {
        if (child.exitCode === null && child.signalCode === null) {
          const exited = once(child, "exit");
          child.kill("SIGKILL");
          await exited;
        }
      }
      for (const pid of workers) if (alive(pid)) process.kill(pid, "SIGKILL");
      await vi.waitFor(() => expect(workers.map(alive)).toEqual(workers.map(() => false)));
      await manager.flush();
      await restarted.flush();
      await storage.flush();
      for (const file of extensionFiles)
        await rm(path.dirname(file), { recursive: true, force: true });
      await rm(cwd, { recursive: true, force: true });
    }
  },
  15_000,
);

test.runIf(process.platform !== "win32").each([
  { mode: "goal-read", status: "active", revision: 0 },
  { mode: "paused-goal", status: "paused", revision: 1 },
  { mode: "attempt-retry", status: "active", revision: 0 },
] as const)(
  "the owning plugin restores the same idle managed Pi agent through $mode",
  async ({ mode, status, revision }) => {
    const cwd = await mkdtemp(path.join(tmpdir(), "openkals-managed-pi-recovery-"));
    const spawned: ChildProcessWithoutNullStreams[] = [];
    const extensionFiles: string[] = [];
    const workers: number[] = [];
    const { client, logger } = nativeClient(spawned, extensionFiles);
    const storagePath = path.join(cwd, "agents");
    const storage = new AgentStorage(storagePath, logger);
    const authorities = createFactoryWorkAuthorityRegistry();
    const owner = authorities.issuer.issue("plugin:software-factory");
    const timelineDirectory = path.join(cwd, "timelines");
    const managers = [0, 1].map(
      () =>
        new AgentManager({
          durableTimelineStore: new FileAgentTimelineStore(timelineDirectory),
          clients: { pi: client },
          registry: storage,
          logger,
          factoryWorkAuthorityVerifier: authorities.verifier,
          factoryPiReservations: new FactoryPiReservations(cwd),
          providerDefinitions: { pi: { enabled: true, validateOptions: (options) => options } },
        }),
    );
    const objective = "Controlled managed Pi recovery test";
    const goal: PiFactorySessionGoal = {
      version: 1,
      scope: "station",
      factoryId: "fixture-factory",
      stationId: "fixture-station",
      goalId: "fixture-goal",
      generation: 1,
      objective,
      objectiveDigest: createHash("sha256").update(objective).digest("hex"),
    };
    let agentId: string | undefined;
    try {
      const config = {
        provider: "pi",
        cwd,
        model: "fixture/cheap",
        providerOptions: {
          factorySessionGoal: goal,
          factorySessionAttempt: { version: 1, attemptId: "resume-attempt" },
          factoryGoalOwner: "plugin:software-factory",
        },
      };
      const options = {
        workspaceId: "fixture-workspace",
        initialTitle: "Retained coworker",
        factoryGoalOwner: "plugin:software-factory",
        factoryWorkAuthority: owner.authority,
        labels: {
          "openkals.factory.id": goal.factoryId,
          "openkals.factory.station": goal.stationId,
          "openkals.factory.generation": "1",
        },
      };
      const first = await managers[0]!.createAgent(config, undefined, options);
      agentId = first.id;
      await vi.waitFor(async () => {
        workers[0] = Number(await readFile(path.join(cwd, "worker.pid"), "utf8"));
        expect(alive(workers[0]!)).toBe(true);
      });
      if (mode === "paused-goal") {
        await managers[0]!.transitionFactorySessionGoal(
          first.id,
          {
            goalId: goal.goalId,
            generation: 1,
            expectedRevision: 0,
            commandId: "pause-before-restart",
            status: "paused",
          },
          owner.authority,
        );
      }
      await managers[0]!.flush();
      const retainedRow = await new FileAgentTimelineStore(timelineDirectory).appendCommitted(
        first.id,
        {
          type: "assistant_message",
          text: "Retained station evidence",
        },
      );
      managers[0]!.prepareForShutdown();
      await managers[0]!.closeAgent(first.id);
      expect(alive(workers[0]!)).toBe(false);
      await managers[0]!.flush();
      await storage.flush();
      const foreign = authorities.issuer.issue("plugin:other");
      const revoked = authorities.issuer.issue("plugin:software-factory");
      revoked.revoke();
      await expect(managers[1]!.getFactorySessionGoal(first.id, foreign.authority)).rejects.toThrow(
        /owned by another plugin/,
      );
      await expect(managers[1]!.getFactorySessionGoal(first.id, revoked.authority)).rejects.toThrow(
        /revoked/,
      );
      expect(spawned).toHaveLength(1);
      if (mode === "attempt-retry") {
        expect((await managers[1]!.createAgent(config, first.id, options)).id).toBe(first.id);
      }
      expect(await managers[1]!.getFactorySessionGoal(first.id, owner.authority)).toMatchObject({
        goalId: goal.goalId,
        generation: 1,
        status,
        revision,
      });
      expect(await managers[1]!.getTimelineRows(first.id)).toEqual([retainedRow]);
      const restored = managers[1]!.getAgent(first.id)!;
      expect(restored.id).toBe(first.id);
      expect(restored.createdAt).toEqual(first.createdAt);
      expect(restored.config.model).toBe("fixture/cheap");
      expect(restored.workspaceId).toBe("fixture-workspace");
      expect(restored.labels).toEqual(first.labels);
      await vi.waitFor(async () => {
        workers[1] = Number(await readFile(path.join(cwd, "worker.pid"), "utf8"));
        expect(workers[1]).not.toBe(workers[0]);
        expect(alive(workers[1]!)).toBe(true);
      });
      expect(alive(workers[0]!)).toBe(false);
      const saved = await new AgentStorage(storagePath, logger).get(first.id);
      expect(saved?.title).toBe("Retained coworker");
      expect(saved?.persistence?.metadata?.runtimeIdleCloseVerified).toBeUndefined();
      expect(saved?.persistence?.metadata?.runtimeCleanupUnconfirmed).toBeUndefined();
      expect(saved?.persistence?.sessionId).toBe(first.persistence?.sessionId);
      await managers[1]!.getFactorySessionGoal(first.id, owner.authority);
      expect(spawned).toHaveLength(2);
    } finally {
      for (const manager of managers) {
        manager.prepareForShutdown();
        if (agentId && manager.getAgent(agentId)) {
          try {
            await manager.closeAgent(agentId);
          } catch {
            /* Clean up owned fixture PIDs below. */
          }
        }
        await manager.flush();
      }
      await cleanupNativeWorkers(spawned, workers);
      await storage.flush();
      for (const file of extensionFiles)
        await rm(path.dirname(file), { recursive: true, force: true });
      await rm(cwd, { recursive: true, force: true });
    }
  },
  15_000,
);
