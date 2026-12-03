// Exact mounted-package goal work proof; pass an absolute app path and evidence directory.
// Uses only isolated Haiku fixtures. Explicit test cleanup is separate from product recovery.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { createRequire } from "node:module";
import type { Page } from "playwright";
import { DaemonClient } from "../../client/src/daemon-client.ts";
import { claudeProjectDir } from "../../server/src/server/agent/providers/claude/project-dir.ts";
const require = createRequire(import.meta.url);
const { smokePackagedDesktopApp } = require("./packaged-app-smoke.js");
const execute = promisify(execFile);
const appPath = process.argv[2] ?? "";
const evidence = process.argv[3] ?? "";
assert.ok(path.isAbsolute(appPath) && path.isAbsolute(evidence));
await mkdir(evidence, { recursive: true });
process.env.OPENKALS_DESKTOP_SMOKE_ARTIFACT_DIR = evidence;
process.env.OPENKALS_DESKTOP_SMOKE_CAPTURE_IDENTITY = "1";
delete process.env.OPENKALS_DESKTOP_SMOKE_START_CHAT;
const pluginId = "mounted-goal-work-smoke";
const method = "smoke.goal.work";
const factoryId = "factory_mounted_goal_work";
const slowCommand = "sleep 16; printf 'native-goal-ok\\n' > goal-proof.txt";
const crashCommand =
  "printf '%s\\n' \"$$\" > writer-started.txt; sleep 16; printf 'native-goal-ok\\n' > goal-proof.txt";
const stopCommand =
  "trap '' TERM; printf '%s\\n' \"$$\" > writer-started.txt; sleep 90; printf 'native-goal-ok\\n' > goal-proof.txt";
const recoverCommand = "printf 'native-goal-ok\\n' > goal-proof.txt";
interface ProcessRow {
  pid: number;
  ppid: number;
  startedAt: string;
  command: string;
}
interface Context {
  appPath: string;
  env: NodeJS.ProcessEnv & { OPENKALS_HOME: string; OPENKALS_LISTEN: string };
  page: Page;
}
interface Job {
  state: "running" | "finished";
  mode: "slow" | "crash" | "stop" | "recover";
  startedAt: number;
  created: Array<{ id: string; provider: string; generation: string }>;
  sends: Array<{ goal: boolean; acceptedAtMs?: number; startedAtMs: number }>;
  result?: { exitStatus: string; generation: number; binding: string };
  parsed?: unknown;
  file?: string | null;
  error?: { code: string | null; message: string };
  runtime?: { execPath: string; electron: string };
}
async function processes(): Promise<ProcessRow[]> {
  const { stdout } = await execute("/bin/ps", ["-A", "-ww", "-o", "pid=,ppid=,lstart=,command="], {
    maxBuffer: 8 * 1024 * 1024,
  });
  return stdout
    .trim()
    .split("\n")
    .map((line) => {
      const m = /^\s*(\d+)\s+(\d+)\s+(.{24})\s+(.+)$/.exec(line);
      assert.ok(m);
      return { pid: Number(m[1]), ppid: Number(m[2]), startedAt: m[3]!, command: m[4]! };
    });
}
async function mappedPaths(pid: number, descriptor: "cwd" | "txt"): Promise<string[]> {
  try {
    const { stdout } = await execute(
      "/usr/sbin/lsof",
      ["-a", "-p", String(pid), "-d", descriptor, "-Fn"],
      { maxBuffer: 1024 * 1024 },
    );
    return stdout
      .split("\n")
      .filter((line) => line.startsWith("n/"))
      .map((line) => line.slice(1));
  } catch {
    return [];
  }
}
function descendant(row: ProcessRow, root: number, rows: ProcessRow[]): boolean {
  const byId = new Map(rows.map((p) => [p.pid, p]));
  const seen = new Set<number>();
  let parent = row.ppid;
  while (parent > 1 && !seen.has(parent)) {
    if (parent === root) return true;
    seen.add(parent);
    parent = byId.get(parent)?.ppid ?? 0;
  }
  return false;
}
function sameProcess(a: ProcessRow, b: ProcessRow): boolean {
  return a.pid === b.pid && a.startedAt === b.startedAt && a.command === b.command;
}
function serverSource(factory: string) {
  return `import { z } from 'zod';
import { readFile } from 'node:fs/promises';
import { createOpenKalsAgentHost } from ${JSON.stringify(path.join(factory, "src/execution/openkals-agent-host.server.ts"))};
import { createOpenKalsStationExecutor } from ${JSON.stringify(path.join(factory, "src/execution/openkals-station.server.ts"))};
import { loadProviderCapabilities } from ${JSON.stringify(path.join(factory, "src/harness/provider-capabilities.server.ts"))};
import { createProviderHealthTracker } from ${JSON.stringify(path.join(factory, "src/harness/provider-health.server.ts"))};
import { parseStationResult } from ${JSON.stringify(path.join(factory, "src/policy/structured-result.shared.ts"))};
const jobs=new Map();
async function contents(cwd){try{return await readFile(cwd+'/goal-proof.txt','utf8');}catch{return null;}}
function snapshot(job){return {state:job.state,mode:job.mode,startedAt:job.startedAt,created:job.created,sends:job.sends,workspaceId:job.workspaceId,inventory:job.inventory,result:job.result,parsed:job.parsed,file:job.file,error:job.error,runtime:job.runtime};}
export async function run(input,{openkals}) {
 if(input.action==='poll'){const job=jobs.get(input.cwd);if(!job)throw Error('Unknown fixture job');return snapshot(job);}
 if(input.action==='cleanup'){const job=jobs.get(input.cwd);if(!job)return null;job.controller.abort();await job.done;await Promise.all(job.created.map(agent=>job.host.ref(agent.id).archive()));jobs.delete(input.cwd);return {cleaned:true};}
 if(jobs.has(input.cwd))throw Error('Fixture job already exists');
 const workspace=await openkals.workspaces.open(input.cwd);if(!workspace.id)throw Error('Fixture requires an execution workspace');
 const stationId='station_'+(input.mode==='recover'?'stop':input.mode);
 const host=createOpenKalsAgentHost(openkals);const inventory=await host.list({includeArchived:true,labels:{'openkals.factory.id':${JSON.stringify(factoryId)},'openkals.factory.station':stationId}});const job={workspaceId:workspace.id,inventory,state:'running',mode:input.mode,startedAt:Date.now(),created:[],sends:[],host,controller:new AbortController()};jobs.set(input.cwd,job);
 const observed={...host,async create(request){if(request.provider!=='claude/claude-haiku-4-5')throw Error('Non-Haiku model refused');if(inventory.some(agent=>agent.workerCleanupUnconfirmed))throw Error('Fixture forbids creating a replacement for a retained uncertain writer');if(request.workspaceId!==workspace.id)throw Error('Fixture workspace mismatch');const agent=await host.create(request);job.created.push({id:agent.id,provider:request.provider,generation:request.labels['openkals.factory.generation']});return {...agent,async send(text,options){const send={goal:options.messageId.endsWith(':goal'),startedAtMs:Date.now()-job.startedAt};job.sends.push(send);await agent.send(text,options);send.acceptedAtMs=Date.now()-job.startedAt;}};}};
 const timer=setTimeout(()=>job.controller.abort(),65000);
 job.done=(async()=>{try{
  const command=input.mode==='crash'?${JSON.stringify(crashCommand)}:input.mode==='stop'?${JSON.stringify(stopCommand)}:input.mode==='recover'?${JSON.stringify(recoverCommand)}:${JSON.stringify(slowCommand)};
  if(input.mode==='stop'){
   const owner=await observed.create({provider:'claude/claude-haiku-4-5',workspaceId:workspace.id,cwd:input.cwd,labels:{'openkals.factory.id':${JSON.stringify(factoryId)},'openkals.factory.station':stationId,'openkals.factory.generation':'1','openkals.factory.role':'goal_work_probe','openkals.factory.class':'anthropic-claude'},modeId:'bypassPermissions',openkalsTools:'none',autoArchive:false});
   await owner.send('/goal Run exactly this Bash command in '+input.cwd+': '+command+'. Finish with {"ok":true} after the command completes.',{messageId:'mounted-owned-close:goal'});
   await new Promise(resolve=>{if(job.controller.signal.aborted)resolve();else job.controller.signal.addEventListener('abort',resolve,{once:true});});return;
  }
  const executor=createOpenKalsStationExecutor({host:observed,capabilities:loadProviderCapabilities(${JSON.stringify(path.join(factory, "src/harness/provider-capabilities.yaml"))}),health:createProviderHealthTracker({cooldownMs:60000}),pool:['claude/claude-haiku-4-5'],factoryId:${JSON.stringify(factoryId)},workspaceId:workspace.id,cwd:input.cwd,maxProviderAttempts:1,resultSchema:z.object({ok:z.boolean()}),modeIdFor:()=> 'bypassPermissions',stationGuidance:async()=>({verification:'',handoff:'',skills:[]})});
  job.result=await executor.run({stationId,skillId:'goal_work_probe',provider:'claude/claude-haiku-4-5',providerPin:'required',goal:'Create '+input.cwd+'/goal-proof.txt containing native-goal-ok followed by a newline, using Bash command: '+command+'. Finish with {"ok":true}.',prompt:'Work in '+input.cwd+'. Run Bash command: '+command+'. Preserve an already correct goal-proof.txt. Return exactly {"ok":true}.',commandId:'mounted_goal_work_'+input.mode,timeoutMs:60000},job.controller.signal);
  job.parsed=parseStationResult(job.result.rawText,z.object({ok:z.boolean()}));
 }catch(error){job.error={code:typeof error.code==='string'?error.code:null,message:String(error.message??error)};}
 finally{clearTimeout(timer);job.file=await contents(input.cwd);job.runtime={execPath:process.execPath,electron:process.versions.electron};job.state='finished';}})();
 return snapshot(job);
}`;
}
async function poll(client: DaemonClient, cwd: string): Promise<Job> {
  return (await client.invokePluginRpc(pluginId, method, { action: "poll", cwd })) as Job;
}
async function start(client: DaemonClient, cwd: string, mode: Job["mode"]) {
  await mkdir(cwd, { recursive: true });
  await client.invokePluginRpc(pluginId, method, { action: "start", mode, cwd });
}
async function waitForJob(client: DaemonClient, cwd: string): Promise<Job> {
  const deadline = Date.now() + 75000;
  while (Date.now() < deadline) {
    const job = await poll(client, cwd);
    if (job.state === "finished") return job;
    await pause(125);
  }
  throw Error("Owned goal job did not settle");
}
async function transcriptModels(
  sessionId: string | undefined,
  cwd: string,
): Promise<{ path: string; models: string[] }> {
  assert.ok(sessionId && /^[a-f0-9-]{36}$/i.test(sessionId));
  const file = path.join(await claudeProjectDir(cwd), sessionId + ".jsonl");
  const text = await readFile(file, "utf8");
  const models = new Set<string>();
  for (const line of text.split("\n").slice(0, -1)) {
    if (!line.trim()) continue;
    const record = JSON.parse(line) as { type?: string; message?: { model?: string } };
    const model = record.type === "assistant" ? record.message?.model : undefined;
    if (model && model !== "<synthetic>") models.add(model);
  }
  assert.ok(models.size > 0, "The owned transcript must record a real model");
  for (const model of models) assert.match(model, /^claude-haiku-4-5/);
  return { path: file, models: [...models] };
}
async function verifyIdleCrash(
  client: DaemonClient,
  cwd: string,
  agentId: string,
  daemonPid: number,
) {
  const owned = await realpath(cwd);
  const rows = await processes();
  const candidates: ProcessRow[] = [];
  for (const row of rows) {
    if (
      descendant(row, daemonPid, rows) &&
      /\bclaude\b/i.test(row.command) &&
      (await mappedPaths(row.pid, "cwd")).includes(owned)
    )
      candidates.push(row);
  }
  assert.equal(candidates.length, 1, "Idle crash requires one uniquely owned Claude process");
  const native = candidates[0]!;
  const agent = (await client.fetchAgent({ agentId }))!.agent;
  assert.equal(agent.status, "idle");
  assert.equal(agent.labels?.["openkals.factory.id"], factoryId);
  assert.match(agent.model ?? "", /^claude-haiku-4-5/);
  const children = await Promise.all(
    rows
      .filter((row) => descendant(row, native.pid, rows))
      .map(async (row) => ({ row, cwd: await mappedPaths(row.pid, "cwd") })),
  );
  try {
    assert.ok((await processes()).some((row) => sameProcess(row, native)));
    process.kill(native.pid, "SIGKILL");
    const deadline = Date.now() + 5000;
    let failed = agent;
    while (Date.now() < deadline) {
      failed = (await client.fetchAgent({ agentId }))!.agent;
      if (failed.status === "error") break;
      await pause(25);
    }
    assert.equal(failed.status, "error");
    assert.match(failed.lastError ?? "", /^Claude tool cleanup is unconfirmed\./);
    assert.equal(failed.persistence?.metadata?.runtimeCleanupUnconfirmed, true);
    return {
      passed: true,
      agentId,
      sessionId: failed.persistence?.sessionId,
      killedPid: native.pid,
      ownedChildPids: children.map((item) => item.row.pid),
      scope: "Completed native-goal owner killed while idle; children explicitly cleaned by test.",
    };
  } finally {
    await cleanCaptured(children);
  }
}
async function verifySlowGoal(client: DaemonClient, cwd: string, daemonPid: number) {
  await start(client, cwd, "slow");
  let liveAfterOldLimit: unknown = null;
  const deadline = Date.now() + 75000;
  let last: Job | null = null;
  while (Date.now() < deadline) {
    last = await poll(client, cwd);
    if (last.state === "finished") break;
    const id = last.created[0]?.id;
    if (id && Date.now() - last.startedAt >= 15500 && liveAfterOldLimit === null) {
      const response = await client.fetchAgent({ agentId: id });
      assert.equal(response?.agent.status, "running");
      assert.equal(response.agent.runtimeInfo?.sessionId, response.agent.persistence?.sessionId);
      assert.equal(response.agent.runtimeInfo?.model, "claude-haiku-4-5");
      assert.match(String(response.agent.runtimeInfo?.extra?.runtimeModel), /^claude-haiku-4-5/);
      const modelEvidence = await transcriptModels(response.agent.persistence?.sessionId, cwd);
      const timeline = await client.fetchAgentTimeline(id, { limit: 100 });
      assert.ok(timeline.entries.some((entry) => entry.item.type === "tool_call"));
      liveAfterOldLimit = {
        atMs: Date.now() - last.startedAt,
        status: response.agent.status,
        modelEvidence,
        runtimeDiagnostics: response.agent.runtimeInfo ?? null,
        toolTimelineRecorded: true,
      };
    }
    await pause(125);
  }
  assert.ok(last && last.state === "finished");
  await writeFile(
    path.join(evidence, "mounted-slow-goal-output.json"),
    JSON.stringify({ last, liveAfterOldLimit }, null, 2) + "\n",
  );
  assert.equal(last.error, undefined);
  assert.equal(last.created.length, 1);
  assert.equal(last.created[0]?.provider, "claude/claude-haiku-4-5");
  assert.equal(last.result?.exitStatus, "completed");
  assert.deepEqual(last.parsed, { ok: true });
  assert.equal(last.file, "native-goal-ok\n");
  assert.ok(liveAfterOldLimit);
  const goal = last.sends.find((send) => send.goal);
  assert.ok(goal?.acceptedAtMs !== undefined);
  assert.ok(goal.acceptedAtMs - goal.startedAtMs < 15000);
  assert.ok(last.runtime);
  assert.ok(last.runtime.execPath.startsWith(appPath));
  assert.ok(last.runtime.electron);
  const idleCrash = await verifyIdleCrash(client, cwd, last.created[0]!.id, daemonPid);
  await client.invokePluginRpc(pluginId, method, { action: "cleanup", cwd });
  return { passed: true, ...last, liveAfterOldLimit, idleCrash };
}
async function ownedCrashTarget(
  client: DaemonClient,
  cwd: string,
  daemonPid: number,
  killOwner = true,
) {
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    const job = await poll(client, cwd);
    assert.equal(job.state, "running", "Crash fixture stopped before an owned writer started");
    let shellPid = 0;
    try {
      shellPid = Number((await readFile(path.join(cwd, "writer-started.txt"), "utf8")).trim());
    } catch {}
    if (shellPid > 1) {
      const rows = await processes();
      const shell = rows.find((row) => row.pid === shellPid);
      const native = rows.find((row) => row.pid === shell?.ppid);
      if (
        shell &&
        native &&
        descendant(native, daemonPid, rows) &&
        /\bclaude\b/i.test(native.command)
      ) {
        const owned = await realpath(cwd);
        assert.ok((await mappedPaths(shell.pid, "cwd")).includes(owned));
        assert.ok((await mappedPaths(native.pid, "cwd")).includes(owned));
        const children = rows.filter((row) => descendant(row, native.pid, rows));
        if (!children.some((row) => /\bsleep\b/.test(row.command))) {
          await pause(25);
          continue;
        }
        assert.equal(job.created.length, 1);
        const agent = (await client.fetchAgent({ agentId: job.created[0]!.id }))?.agent;
        assert.ok(agent);
        assert.equal(agent.provider, "claude");
        assert.match(agent.model ?? "", /^claude-haiku-4-5/);
        const modelEvidence = await transcriptModels(agent.persistence?.sessionId, cwd);
        assert.equal(agent.labels?.["openkals.factory.id"], factoryId);
        const fresh = await processes();
        assert.ok(fresh.some((row) => sameProcess(row, native)));
        assert.ok(fresh.some((row) => sameProcess(row, shell)));
        assert.ok(!/--fallback-model/.test(native.command));
        const ownedChildren = await Promise.all(
          children.map(async (row) => ({ row, cwd: await mappedPaths(row.pid, "cwd") })),
        );
        if (killOwner) process.kill(native.pid, "SIGKILL");
        return { native, ownedChildren, modelEvidence };
      }
    }
    await pause(25);
  }
  throw Error("No uniquely owned Bash writer found for crash injection");
}
async function cleanCaptured(children: Array<{ row: ProcessRow; cwd: string[] }>) {
  for (const item of children) {
    const fresh = (await processes()).find((row) => sameProcess(row, item.row));
    if (!fresh) continue;
    const directories = await mappedPaths(item.row.pid, "cwd");
    assert.ok(directories.some((folder) => item.cwd.includes(folder)));
    process.kill(item.row.pid, "SIGSTOP");
  }
  for (const item of children.toReversed()) {
    if ((await processes()).some((row) => sameProcess(row, item.row)))
      process.kill(item.row.pid, "SIGKILL");
  }
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const rows = await processes();
    if (!children.some((item) => rows.some((row) => sameProcess(row, item.row)))) return;
    await pause(25);
  }
  throw Error("Test-owned child cleanup did not finish");
}
async function verifyCrashFence(client: DaemonClient, cwd: string, daemonPid: number) {
  await start(client, cwd, "crash");
  let owned: Awaited<ReturnType<typeof ownedCrashTarget>> | null = null;
  try {
    owned = await ownedCrashTarget(client, cwd, daemonPid);
    const job = await waitForJob(client, cwd);
    await writeFile(
      path.join(evidence, "mounted-shell-crash-output.json"),
      JSON.stringify(job, null, 2) + "\n",
    );
    assert.equal(job.error?.code, "station_worker_cleanup_uncertain");
    assert.equal(job.created.length, 1);
    assert.equal(job.created[0]?.provider, "claude/claude-haiku-4-5");
    assert.equal(job.result, undefined);
    const agent = (await client.fetchAgent({ agentId: job.created[0]!.id }))?.agent;
    assert.match(agent?.lastError ?? "", /^Claude tool cleanup is unconfirmed\./);
    return {
      passed: true,
      ...job,
      killedPid: owned.native.pid,
      modelEvidence: owned.modelEvidence,
      ownedChildPids: owned.ownedChildren.map((item) => item.row.pid),
      scope:
        "Actual packaged executor fenced after a real Bash-owner SIGKILL; child cleanup below is explicit test cleanup, not automatic product recovery.",
    };
  } finally {
    if (owned) await cleanCaptured(owned.ownedChildren);
    await client.invokePluginRpc(pluginId, method, { action: "cleanup", cwd });
  }
}
async function verifyOwnedClose(client: DaemonClient, cwd: string, daemonPid: number) {
  await start(client, cwd, "stop");
  let owned: Awaited<ReturnType<typeof ownedCrashTarget>> | null = null;
  let productSurvivors: ProcessRow[] | null = null;
  let recovered: Job | null = null;
  let archiveMs: number | null = null;
  try {
    owned = await ownedCrashTarget(client, cwd, daemonPid, false);
    const stopped = await poll(client, cwd);
    assert.equal(stopped.created.length, 1);
    const began = Date.now();
    await client.archiveAgent(stopped.created[0]!.id);
    archiveMs = Date.now() - began;
    const captured = [owned.native, ...owned.ownedChildren.map((item) => item.row)];
    const rows = await processes();
    productSurvivors = captured.filter((row) => rows.some((current) => sameProcess(row, current)));
    assert.deepEqual(
      productSurvivors,
      [],
      "Archive acknowledged while an observed worker survived",
    );
    const archived = (await client.fetchAgent({ agentId: stopped.created[0]!.id }))!.agent;
    assert.notEqual(archived.persistence?.metadata?.runtimeCleanupUnconfirmed, true);
    await client.invokePluginRpc(pluginId, method, { action: "cleanup", cwd });
    await start(client, cwd, "recover");
    recovered = await waitForJob(client, cwd);
    assert.equal(recovered.error, undefined);
    assert.equal(recovered.created.length, 1);
    assert.equal(recovered.created[0]!.generation, "2");
    assert.equal(recovered.result?.exitStatus, "completed");
    assert.equal(recovered.result?.binding, "claude/claude-haiku-4-5");
    assert.deepEqual(recovered.parsed, { ok: true });
    assert.equal(recovered.file, "native-goal-ok\n");
    const current = (await client.fetchAgent({ agentId: recovered.created[0]!.id }))!.agent;
    const recoveryModel = await transcriptModels(current.persistence?.sessionId, cwd);
    return {
      passed: true,
      archiveMs,
      captured,
      productSurvivors,
      firstModel: owned.modelEvidence,
      recoveryModel,
      recovered,
      manualCleanupNeeded: false,
      scope:
        "Explicit archive of a live Bash owner, then same-pin generation-2 file completion. No unexpected-crash recovery or arbitrary unobserved-process claim.",
    };
  } finally {
    await writeFile(
      path.join(evidence, "mounted-owned-close-attempt.json"),
      JSON.stringify({ archiveMs, productSurvivors, recovered }, null, 2) + "\n",
    );
    if (owned)
      await cleanCaptured([
        { row: owned.native, cwd: [await realpath(cwd)] },
        ...owned.ownedChildren,
      ]);
    await client.invokePluginRpc(pluginId, method, { action: "cleanup", cwd });
  }
}
async function additionalSmoke({ env, page }: Context) {
  assert.match(path.basename(env.OPENKALS_HOME), /^openkals-smoke-daemon-home-/);
  assert.ok(!env.OPENKALS_LISTEN.endsWith(":6767"));
  const lock = JSON.parse(await readFile(path.join(env.OPENKALS_HOME, "openkals.pid"), "utf8")) as {
    pid: number;
    desktopManaged: boolean;
  };
  assert.ok(lock.desktopManaged && lock.pid > 1);
  assert.ok(
    (await mappedPaths(lock.pid, "txt")).some((file) => file.startsWith(appPath + "/Contents/")),
  );
  const root = await mkdtemp(path.join(tmpdir(), "openkals-mounted-goal-work-"));
  const directory = path.join(root, "plugin");
  await mkdir(directory);
  let client = new DaemonClient({
    url: `ws://${env.OPENKALS_LISTEN}/ws`,
    clientId: "mounted-goal-work",
    clientType: "cli",
    appVersion: "2.6.7",
  });
  let installed = false;
  try {
    await client.connect();
    assert.equal((await client.fetchAgents()).entries.length, 0);
    await writeFile(path.join(directory, "openkals-plugin.json"), JSON.stringify({ id: pluginId }));
    await writeFile(
      path.join(directory, "contracts.shared.ts"),
      `import {z} from 'zod';import{defineRpc}from '@openkals/plugin/server';export const rpc=defineRpc({name:${JSON.stringify(method)},input:z.object({action:z.enum(['start','poll','cleanup']),cwd:z.string(),mode:z.enum(['slow','crash','stop','recover']).optional()}),output:z.unknown()});`,
    );
    await writeFile(
      path.join(directory, "run.server.ts"),
      serverSource(path.join(appPath, "Contents/Resources/plugins/software-factory")),
    );
    await writeFile(
      path.join(directory, "index.ts"),
      `import{rpc}from './contracts.shared';import{run}from './run.server';export default function contribute(plugin){plugin.handle(rpc,run);return()=>{};}`,
    );
    await client.installDirectoryPlugin(directory);
    installed = true;
    if (process.env.OPENKALS_DESKTOP_SMOKE_FACTORY_CASE === "owned-close") {
      const ownedClose = await verifyOwnedClose(client, path.join(root, "owned-close"), lock.pid);
      await writeFile(
        path.join(evidence, "mounted-goal-work-receipt.json"),
        JSON.stringify(
          {
            passed: true,
            ownedClose,
            privateDaemonPid: lock.pid,
            privateDaemonListen: env.OPENKALS_LISTEN,
            published: false,
          },
          null,
          2,
        ) + "\n",
      );
      console.log(
        "Mounted archive stopped its observed workers; the next Haiku generation completed without overlap",
      );
      return;
    }
    const slow = await verifySlowGoal(client, path.join(root, "slow"), lock.pid);
    console.log("Mounted goal kept running beyond 15 seconds and completed its file");
    const crash = await verifyCrashFence(client, path.join(root, "crash"), lock.pid);
    console.log("Mounted shell-owner crash retained the uncertain writer without replay");
    const originalId = crash.created[0]!.id;
    const original = (await client.fetchAgent({ agentId: originalId }))!.agent;
    assert.equal(original.persistence?.metadata?.runtimeCleanupUnconfirmed, true);
    await client.close();
    // The app was launched with a temporary daemon home and random listen port;
    // this bridge action restarts only that verified desktop-managed instance.
    const restarted = (await page.evaluate(async () => {
      const bridge = (
        window as unknown as {
          openkalsDesktop: { invoke(command: string): Promise<unknown> };
        }
      ).openkalsDesktop;
      return await bridge.invoke("restart_desktop_daemon");
    })) as { pid: number; listen: string; desktopManaged: boolean; status: string };
    assert.equal(restarted.status, "running");
    assert.equal(restarted.listen, env.OPENKALS_LISTEN);
    assert.equal(restarted.desktopManaged, true);
    assert.notEqual(restarted.pid, lock.pid);
    assert.ok(
      (await mappedPaths(restarted.pid, "txt")).some((file) =>
        file.startsWith(appPath + "/Contents/"),
      ),
    );
    client = new DaemonClient({
      url: `ws://${env.OPENKALS_LISTEN}/ws`,
      clientId: "mounted-goal-work-restored",
      clientType: "cli",
      appVersion: "2.6.7",
    });
    await client.connect();
    await client.fetchAgents();
    const restored = (await client.fetchAgent({ agentId: originalId }))!.agent;
    assert.equal(restored.persistence?.sessionId, original.persistence?.sessionId);
    assert.equal(restored.persistence?.metadata?.runtimeCleanupUnconfirmed, true);
    const restoredIdle = (await client.fetchAgent({ agentId: slow.idleCrash.agentId }))!.agent;
    assert.equal(restoredIdle.persistence?.sessionId, slow.idleCrash.sessionId);
    assert.equal(restoredIdle.persistence?.metadata?.runtimeCleanupUnconfirmed, true);
    const idleHistory = await client.fetchAgentTimeline(slow.idleCrash.agentId, { limit: 100 });
    assert.ok(
      idleHistory.entries.some(
        (row) =>
          row.item.type === "assistant_message" &&
          row.item.text.includes("Claude tool cleanup is unconfirmed."),
      ),
    );
    const history = await client.fetchAgentTimeline(originalId, { limit: 100 });
    assert.ok(
      history.entries.some(
        (row) =>
          row.item.type === "assistant_message" &&
          row.item.text.includes("Claude tool cleanup is unconfirmed."),
      ),
    );
    await start(client, path.join(root, "crash"), "crash");
    const afterRestart = await waitForJob(client, path.join(root, "crash"));
    await writeFile(
      path.join(evidence, "mounted-restored-owner-output.json"),
      JSON.stringify(afterRestart, null, 2) + "\n",
    );
    assert.equal(afterRestart.error?.code, "station_worker_cleanup_uncertain");
    assert.equal(afterRestart.created.length, 0);
    await client.invokePluginRpc(pluginId, method, {
      action: "cleanup",
      cwd: path.join(root, "crash"),
    });
    await start(client, path.join(root, "slow"), "slow");
    const idleAfterRestart = await waitForJob(client, path.join(root, "slow"));
    assert.equal(idleAfterRestart.error?.code, "station_worker_cleanup_uncertain");
    assert.equal(idleAfterRestart.created.length, 0);
    await client.invokePluginRpc(pluginId, method, {
      action: "cleanup",
      cwd: path.join(root, "slow"),
    });
    console.log(
      "Mounted daemon restart retained the recorded owner and refused a replacement writer",
    );
    await writeFile(
      path.join(evidence, "mounted-goal-work-receipt.json"),
      JSON.stringify(
        {
          passed: true,
          slow,
          crash,
          restart: {
            passed: true,
            previousPid: lock.pid,
            pid: restarted.pid,
            agentId: originalId,
            historyEntries: history.entries.length,
            idleAfterRestart,
            idleOwner: slow.idleCrash.agentId,
            afterRestart,
          },
          privateDaemonPid: lock.pid,
          privateDaemonListen: env.OPENKALS_LISTEN,
          toolChildrenCleanedExplicitlyByTest: true,
          published: false,
          scope:
            "Exact mounted production-configured private daemon and Factory executor, with temporary trusted fixture RPCs. Not a completed Factory pipeline.",
        },
        null,
        2,
      ) + "\n",
    );
  } finally {
    if (installed) await client.removePlugin(pluginId);
    await client.close();
    await rm(root, { recursive: true, force: true });
  }
}
await smokePackagedDesktopApp({ appPath, additionalSmoke });
