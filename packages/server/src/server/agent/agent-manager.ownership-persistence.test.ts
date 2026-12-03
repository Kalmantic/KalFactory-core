import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import type { ObservedProcessTree } from "../../utils/tree-kill.js";
import { AgentManager } from "./agent-manager.js";
import { AgentStorage } from "./agent-storage.js";
import type { AgentSession } from "./agent-sdk-types.js";
import { PiRpcAgentClient } from "./providers/pi/agent.js";
import { PiCliRuntime } from "./providers/pi/cli-runtime.js";

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test.runIf(process.platform !== "win32")(
  "persists workers discovered while idle without another prompt or owner failure",
  async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "openkals-idle-ownership-"));
    const logger = createTestLogger();
    let owner: ChildProcessWithoutNullStreams | undefined;
    let providerSession: AgentSession | undefined;
    let workerPid: number | undefined;
    const extensionFiles: string[] = [];
    const runtime = new PiCliRuntime({
      logger,
      command: [
        process.execPath,
        "-e",
        String.raw`
        const fs=require('node:fs'),path=require('node:path'),cwd=process.cwd();
        const sessionFile=path.join(cwd,'session.jsonl');
        fs.writeFileSync(sessionFile,JSON.stringify({type:'session',version:3,id:'quiet-owner',cwd})+'\n');
        const state={sessionId:'quiet-owner',sessionFile,model:{provider:'fixture',id:'cheap'},thinkingLevel:'off',isStreaming:false,isCompacting:false,autoCompactionEnabled:false,messageCount:0,pendingMessageCount:0};
        require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
          const c=JSON.parse(line);let data={};
          if(c.type==='get_state')data=state;
          if(c.type==='get_commands')data={commands:[]};
          if(c.type==='get_messages')data={messages:[]};
          if(c.type==='get_session_stats')data={tokens:{input:0,output:0},cost:0};
          if(c.type==='prompt')throw Error('This fixture must not receive a model prompt');
          process.stdout.write(JSON.stringify({type:'response',id:c.id,success:true,data})+'\n');
        });
        let started=false;setInterval(()=>{
          if(started||!fs.existsSync(path.join(cwd,'start.flag')))return;
          started=true;
          const child=require('node:child_process').spawn(process.execPath,['-e',
            "process.on('SIGTERM',()=>{});require('node:fs').writeFileSync(process.argv[1],String(process.pid));setInterval(()=>{},1000)",
            path.join(cwd,'worker.pid')],{detached:true,stdio:'ignore'});
          child.unref();
        },25);
      `,
        "--",
      ],
      spawnProcess(launch) {
        owner = spawn(launch.argv[0], launch.argv.slice(1), { cwd: launch.cwd, stdio: "pipe" });
        extensionFiles.push(...(launch.extensionPaths ?? []));
        return owner;
      },
    });
    const client = new PiRpcAgentClient({ logger, runtime });
    const create = client.createSession.bind(client);
    client.createSession = async (...args) => {
      providerSession = await create(...args);
      return providerSession;
    };
    const storagePath = path.join(cwd, "agents");
    const storage = new AgentStorage(storagePath, logger);
    const manager = new AgentManager({ clients: { pi: client }, registry: storage, logger });
    try {
      const agent = await manager.createAgent(
        { provider: "pi", cwd, model: "fixture/cheap" },
        undefined,
        { workspaceId: undefined },
      );
      await manager.flush();
      await storage.flush();
      const before = await new AgentStorage(storagePath, logger).get(agent.id);
      await writeFile(path.join(cwd, "start.flag"), "start controlled worker");
      await vi.waitFor(
        async () => {
          workerPid = Number(await readFile(path.join(cwd, "worker.pid"), "utf8"));
          const observed = providerSession!.describePersistence()?.metadata
            ?.runtimeObservedProcessTree as ObservedProcessTree | undefined;
          expect(observed?.processes.some((row) => row.pid === workerPid)).toBe(true);
        },
        { timeout: 5_000 },
      );
      await vi.waitFor(
        async () => {
          await manager.flush();
          await storage.flush();
          const record = await new AgentStorage(storagePath, logger).get(agent.id);
          const observed = record?.persistence?.metadata?.runtimeObservedProcessTree as
            | ObservedProcessTree
            | undefined;
          expect(observed?.processes.some((row) => row.pid === workerPid)).toBe(true);
          expect(record?.config.model).toBe("fixture/cheap");
          expect(record?.lastUserMessageAt).toBe(before?.lastUserMessageAt);
          expect(record?.lastActivityAt).toBe(before?.lastActivityAt);
        },
        { timeout: 5_000 },
      );
      expect(alive(workerPid!)).toBe(true);
      await manager.closeAgent(agent.id);
      expect(alive(workerPid!)).toBe(false);
      await manager.flush();
      await storage.flush();
      const closed = await new AgentStorage(storagePath, logger).get(agent.id);
      expect(closed?.lastStatus).toBe("closed");
      expect(closed?.persistence?.metadata?.runtimeCleanupUnconfirmed).not.toBe(true);
    } finally {
      await providerSession?.close().catch(() => undefined);
      if (owner && owner.exitCode === null && owner.signalCode === null) {
        const exited = once(owner, "exit");
        owner.kill("SIGKILL");
        await exited;
      }
      if (workerPid && alive(workerPid)) process.kill(workerPid, "SIGKILL");
      if (workerPid) await vi.waitFor(() => expect(alive(workerPid!)).toBe(false));
      await manager.flush();
      await storage.flush();
      for (const file of extensionFiles)
        await rm(path.dirname(file), { recursive: true, force: true });
      await rm(cwd, { recursive: true, force: true });
    }
  },
  15_000,
);
