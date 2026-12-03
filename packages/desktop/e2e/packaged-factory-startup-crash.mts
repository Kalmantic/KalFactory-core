// Exact mounted-app recovery proof. Pass an absolute app path and evidence directory.
// Owns a temporary daemon and Haiku fixture; never targets the production daemon.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { createRequire } from "node:module";
import { DaemonClient } from "../../client/src/daemon-client.ts";
import { createopenKalsApi } from "../../client/src/index.ts";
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
const factoryId = "factory_mounted_init_smoke";
const pluginId = "mounted-init-smoke";
const method = "smoke.station.crash.run";
interface ProcessRow {
  pid: number;
  ppid: number;
  command: string;
}
async function processes(): Promise<ProcessRow[]> {
  const { stdout } = await execute("/bin/ps", ["-A", "-ww", "-o", "pid=,ppid=,command="], {
    maxBuffer: 8 * 1024 * 1024,
  });
  return stdout
    .trim()
    .split("\n")
    .map((line) => {
      const m = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
      assert.ok(m);
      return { pid: Number(m[1]), ppid: Number(m[2]), command: m[3]! };
    });
}
async function mappedPaths(pid: number, descriptor: "txt" | "cwd"): Promise<string[]> {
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
function descendant(row: ProcessRow, root: number, rows: ProcessRow[]) {
  const byId = new Map(rows.map((item) => [item.pid, item]));
  const seen = new Set<number>();
  let parent = row.ppid;
  while (parent > 1 && !seen.has(parent)) {
    if (parent === root) return true;
    seen.add(parent);
    parent = byId.get(parent)?.ppid ?? 0;
  }
  return false;
}
function serverSource(factory: string) {
  return `import { z } from 'zod';
import { writeFile } from 'node:fs/promises';
import { createOpenKalsAgentHost } from ${JSON.stringify(path.join(factory, "src/execution/openkals-agent-host.server.ts"))};
import { createOpenKalsStationExecutor } from ${JSON.stringify(path.join(factory, "src/execution/openkals-station.server.ts"))};
import { loadProviderCapabilities } from ${JSON.stringify(path.join(factory, "src/harness/provider-capabilities.server.ts"))};
import { createProviderHealthTracker } from ${JSON.stringify(path.join(factory, "src/harness/provider-health.server.ts"))};
import { parseStationResult } from ${JSON.stringify(path.join(factory, "src/policy/structured-result.shared.ts"))};
export async function run(input, { openkals }) {
 const host = createOpenKalsAgentHost(openkals);
 const created = [];
 const goalSends = [];
 const observed = {...host, async create(request) {
   if(request.provider !== 'claude/claude-haiku-4-5') throw new Error('Non-Haiku model refused');
   const agent = await host.create(request);
   created.push({id:agent.id, provider:request.provider, generation:request.labels['openkals.factory.generation']});
   return {...agent, async send(text, options) {
     if (!options.messageId.endsWith(':goal')) return agent.send(text,options);
     const record = {agentId:agent.id, command:text, accepted:false}; goalSends.push(record);
     if(request.labels['openkals.factory.generation']==='1') await writeFile(input.cwd+'/goal-pending.json',JSON.stringify({agentId:agent.id,provider:request.provider,generation:'1'}));
     try { await agent.send(text,options); record.accepted=true; }
     catch(error) {
       const failed=await agent.refresh();
       record.status=failed?.status; record.lastError=failed?.lastError;
       throw error;
     }
   }};
 }};
 const controller = new AbortController();
 const timer = setTimeout(()=>controller.abort(),24000);
 try {
  const executor = createOpenKalsStationExecutor({host:observed, capabilities:loadProviderCapabilities(${JSON.stringify(path.join(factory, "src/harness/provider-capabilities.yaml"))}),
    health:createProviderHealthTracker({cooldownMs:60000}), pool:['claude/claude-haiku-4-5'],
    factoryId:${JSON.stringify(factoryId)}, cwd:input.cwd, maxProviderAttempts:1,
    resultSchema:z.object({ok:z.boolean()}), modeIdFor:()=> 'bypassPermissions',
    stationGuidance:async()=>({verification:'',handoff:'',skills:[]}) });
  const result = await executor.run({stationId:'station_crash_probe', skillId:'crash_probe',
    provider:'claude/claude-haiku-4-5',providerPin:'required',
    goal:'Return exactly {"ok":true} as your final response. Do not use tools or change files.',
    prompt:'Return exactly {"ok":true}. Do not use tools or change files.',
    commandId:'mounted_goal_crash',timeoutMs:23000},controller.signal);
  return {created,goalSends,result,parsed:parseStationResult(result.rawText,z.object({ok:z.boolean()})),runtime:{execPath:process.execPath,electron:process.versions.electron,node:process.versions.node,modules:process.versions.modules},factorySource:${JSON.stringify(factory)}};
 } finally {
  clearTimeout(timer); controller.abort();
  await Promise.allSettled(created.map(agent=>host.ref(agent.id).archive()));
 }
}`;
}
interface CrashOutput {
  created: Array<{ id: string; provider: string; generation: string }>;
  goalSends: Array<{
    agentId: string;
    command: string;
    accepted: boolean;
    status?: string;
    lastError?: string;
  }>;
  result: { binding: string; generation: number; exitStatus: string; rawText: string };
  parsed: unknown;
  runtime: { execPath: string; electron: string; node: string; modules: string };
  factorySource: string;
}
function verifyCrashOutput(output: CrashOutput) {
  assert.deepEqual(
    output.created.map((agent) => agent.provider),
    ["claude/claude-haiku-4-5", "claude/claude-haiku-4-5"],
  );
  assert.deepEqual(
    output.created.map((agent) => agent.generation),
    ["1", "2"],
  );
  assert.equal(output.goalSends.length, 2);
  assert.equal(output.goalSends[0]?.accepted, false);
  assert.equal(output.goalSends[0]?.status, "error");
  assert.match(output.goalSends[0]?.lastError ?? "", /SIGKILL/);
  assert.equal(output.goalSends[1]?.accepted, true);
  assert.equal(output.result.exitStatus, "completed");
  assert.equal(output.result.generation, 2);
  assert.equal(output.result.binding, "claude/claude-haiku-4-5");
  assert.deepEqual(output.parsed, { ok: true });
  assert.ok(output.runtime.execPath.startsWith(appPath));
  assert.ok(output.runtime.electron);
}

interface Context {
  appPath: string;
  env: NodeJS.ProcessEnv & { OPENKALS_HOME: string; OPENKALS_LISTEN: string };
}
await smokePackagedDesktopApp({
  appPath,
  async additionalSmoke({ env }: Context) {
    assert.match(path.basename(env.OPENKALS_HOME), /^openkals-smoke-daemon-home-/);
    assert.ok(!env.OPENKALS_LISTEN.endsWith(":6767"));
    const lock = JSON.parse(
      await readFile(path.join(env.OPENKALS_HOME, "openkals.pid"), "utf8"),
    ) as { pid: number; desktopManaged: boolean };
    assert.ok(lock.desktopManaged && Number.isInteger(lock.pid) && lock.pid > 1);
    const initial = await processes();
    assert.ok(
      initial.some((p) => p.pid === lock.pid),
      "Private daemon PID must be alive",
    );
    assert.ok(
      (await mappedPaths(lock.pid, "txt")).some((file) => file.startsWith(appPath + "/Contents/")),
      "Private daemon executable must belong to mounted app",
    );
    const client = new DaemonClient({
      url: `ws://${env.OPENKALS_LISTEN}/ws`,
      clientId: "mounted-crash-proof",
      clientType: "cli",
      appVersion: "2.6.4",
    });
    const cwd = await mkdtemp(path.join(tmpdir(), "openkals-mounted-goal-crash-"));
    const directory = path.join(cwd, "plugin");
    await mkdir(directory);
    let installed = false;
    try {
      await client.connect();
      const api = createopenKalsApi(client);
      assert.equal(
        (await api.agents.list()).entries.length,
        0,
        "Private daemon must have no pre-existing agents",
      );
      await writeFile(
        path.join(directory, "openkals-plugin.json"),
        JSON.stringify({ id: pluginId }),
      );
      await writeFile(
        path.join(directory, "contracts.shared.ts"),
        `import { z } from 'zod'; import { defineRpc } from '@openkals/plugin/server'; export const rpc=defineRpc({name:${JSON.stringify(method)},input:z.object({cwd:z.string()}),output:z.unknown()});`,
      );
      await writeFile(
        path.join(directory, "run.server.ts"),
        serverSource(path.join(appPath, "Contents/Resources/plugins/software-factory")),
      );
      await writeFile(
        path.join(directory, "index.ts"),
        `import { rpc } from './contracts.shared'; import { run } from './run.server'; export default function contribute(plugin) { plugin.handle(rpc,run); return ()=>{}; }`,
      );
      await client.installDirectoryPlugin(directory);
      installed = true;
      let finished = false;
      let settled: unknown = null;
      const pending = client.invokePluginRpc(pluginId, method, { cwd });
      void pending.then(
        (value) => {
          settled = { ok: true, value };
          finished = true;
          return settled;
        },
        (error) => {
          settled = { ok: false, error: String(error) };
          finished = true;
        },
      );
      let killedPid: number | null = null;
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline) {
        if (finished) break;
        const rows = await processes();
        const possible = rows.filter(
          (row) =>
            descendant(row, lock.pid, rows) &&
            !/--(?:version|help)\b/.test(row.command) &&
            (/--output-format\s+stream-json/.test(row.command) || /\bclaude\b/i.test(row.command)),
        );
        const owned = await realpath(cwd);
        const candidates: ProcessRow[] = [];
        for (const row of possible) {
          if ((await mappedPaths(row.pid, "cwd")).includes(owned)) candidates.push(row);
        }
        let marker: { agentId: string; provider: string; generation: string } | null = null;
        try {
          marker = JSON.parse(await readFile(path.join(cwd, "goal-pending.json"), "utf8"));
        } catch {}
        if (candidates.length && marker) {
          assert.equal(marker.provider, "claude/claude-haiku-4-5");
          assert.equal(marker.generation, "1");
          assert.equal(candidates.length, 1, "Only one owned Haiku CLI may be present");
          const response = await client.fetchAgent({ agentId: marker.agentId });
          const agent = response?.agent;
          assert.ok(agent);
          assert.equal(agent.labels?.["openkals.factory.id"], factoryId);
          assert.equal(agent.provider, "claude");
          assert.match(agent.model ?? "", /^claude-haiku-4-5/);
          const candidate = candidates[0]!;
          const fresh = await processes();
          const exact = fresh.find((row) => row.pid === candidate.pid);
          assert.ok(
            exact && exact.command === candidate.command && descendant(exact, lock.pid, fresh),
          );
          assert.ok(!/--fallback-model/.test(exact.command));
          assert.ok((await mappedPaths(candidate.pid, "cwd")).includes(owned));
          process.kill(candidate.pid, "SIGKILL");
          killedPid = candidate.pid;
          break;
        }
        await pause(25);
      }
      if (!killedPid) {
        const rows = await processes();
        const children = rows.filter((row) => descendant(row, lock.pid, rows));
        const agents = await api.agents.list();
        await writeFile(
          path.join(evidence, "crash-probe-diagnostics.json"),
          JSON.stringify(
            {
              finished,
              settled,
              agents,
              descendants: await Promise.all(
                children.map(async (row) => ({
                  pid: row.pid,
                  ppid: row.ppid,
                  claude: /claude/i.test(row.command),
                  stream: /--output-format/.test(row.command),
                  cwd: await mappedPaths(row.pid, "cwd"),
                })),
              ),
            },
            null,
            2,
          ) + "\n",
        );
      }
      assert.ok(killedPid, "No owned Haiku process was killed; see crash-probe-diagnostics.json");
      const output = (await pending) as CrashOutput;
      await writeFile(
        path.join(evidence, "mounted-goal-crash-output.json"),
        JSON.stringify({ killedPid, privateDaemonPid: lock.pid, ...output }, null, 2) + "\n",
      );
      verifyCrashOutput(output);
      await writeFile(
        path.join(evidence, "mounted-goal-crash-receipt.json"),
        JSON.stringify(
          {
            passed: true,
            killedPid,
            privateDaemonPid: lock.pid,
            privateDaemonListen: env.OPENKALS_LISTEN,
            ...output,
            scope:
              "Actual mounted Factory executor in a temporary test plugin running on the exact packaged production-configured daemon. Owned Haiku CLI SIGKILL during initial goal startup, then same-model generation-2 JSON completion. Not a completed Factory pipeline.",
            published: false,
          },
          null,
          2,
        ) + "\n",
      );
      console.log("Exact mounted package recovered from owned Haiku goal-initialization SIGKILL");
    } finally {
      if (installed) await client.removePlugin(pluginId);
      await client.close();
      await rm(cwd, { recursive: true, force: true });
    }
  },
});
