import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { JsonlRpcProcess } from "./jsonl-rpc-process.js";

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test.runIf(process.platform !== "win32")(
  "an exit subscriber closing the transport cannot suppress observed orphan cleanup",
  async () => {
    const cwd = await mkdtemp(join(tmpdir(), "openkals-jsonl-exit-close-"));
    let owner: ChildProcessWithoutNullStreams | undefined;
    let workerPid: number | undefined;
    const transport = new JsonlRpcProcess({
      launch: {
        command: process.execPath,
        cwd,
        args: [
          "-e",
          String.raw`
        const worker = require('node:child_process').spawn(process.execPath, ['-e',
          "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"], {detached:true,stdio:'ignore'});
        worker.unref();
        require('node:fs').writeFileSync('fixture-pids.json',JSON.stringify({owner:process.pid,worker:worker.pid}));
        require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
          const command=JSON.parse(line);
          process.stdout.write(JSON.stringify({type:'response',id:command.id,success:true,data:{workerPid:worker.pid}})+'\n');
        });setInterval(()=>{},1000);
      `,
        ],
      },
      logger: createTestLogger(),
      spawn(launch) {
        owner = spawn(launch.command, launch.args, { cwd: launch.cwd, stdio: "pipe" });
        return owner;
      },
    });
    try {
      workerPid = ((await transport.request({ type: "ready" })) as { workerPid: number }).workerPid;
      await vi.waitFor(
        () => {
          expect(
            transport.describeProcessTree()?.processes.some((row) => row.pid === workerPid),
          ).toBe(true);
        },
        { timeout: 5_000 },
      );
      let closeAfterExit: Promise<string> | undefined;
      const exited = new Promise<void>((resolve) => {
        transport.onExit(() => {
          closeAfterExit = transport.close().then(
            () => "unexpected success",
            (error: Error) => error.message,
          );
          resolve();
        });
      });
      owner!.kill("SIGKILL");
      await exited;
      await expect(closeAfterExit).resolves.toContain("process-tree cleanup is unconfirmed");
      await vi.waitFor(() => expect(alive(workerPid!)).toBe(false), { timeout: 5_000 });
    } finally {
      await transport.close().catch(() => undefined);
      if (owner && owner.exitCode === null && owner.signalCode === null) {
        const exited = once(owner, "exit");
        owner.kill("SIGKILL");
        await exited;
      }
      if (workerPid && alive(workerPid)) process.kill(workerPid, "SIGKILL");
      if (workerPid) await vi.waitFor(() => expect(alive(workerPid!)).toBe(false));
      await rm(cwd, { recursive: true, force: true });
    }
  },
  15_000,
);
