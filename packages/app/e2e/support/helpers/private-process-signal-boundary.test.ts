import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import { promisify } from "node:util";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  preparePrivateProcessInspection,
  withPrivateProcessSignalBoundary,
} from "./private-process-signal-boundary";

test(
  "a sandboxed test cannot stop an outside fixture but can stop its own child",
  {
    skip: process.platform !== "darwin",
  },
  async () => {
    const outside = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"]);
    await once(outside, "spawn");
    try {
      const source = `
      import { spawn } from 'node:child_process';
      import { once } from 'node:events';
      const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)']);
      await once(child, 'spawn');
      let errorCode = null;
      try {
        try { process.kill(Number(process.argv[1]), 'SIGTERM'); }
        catch (error) { errorCode = error.code; }
        const stopped = once(child, 'exit');
        child.kill('SIGTERM');
        const [code, signal] = await stopped;
        console.log(JSON.stringify({ errorCode, code, signal }));
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }
    `;
      const launch = withPrivateProcessSignalBoundary({
        command: process.execPath,
        args: ["--input-type=module", "-e", source, String(outside.pid)],
      });
      const { stdout } = await promisify(execFile)(launch.command, launch.args, { timeout: 10000 });
      assert.deepEqual(JSON.parse(stdout), { errorCode: "EPERM", code: null, signal: "SIGTERM" });
      assert.equal(outside.exitCode, null);
      assert.equal(outside.signalCode, null);
    } finally {
      if (outside.exitCode === null && outside.signalCode === null) {
        const stopped = once(outside, "exit");
        outside.kill("SIGTERM");
        await stopped;
      }
    }
  },
);

test("requesting the boundary on an unsupported host fails closed", () => {
  assert.throws(
    () => withPrivateProcessSignalBoundary({ command: process.execPath, args: [] }, "linux"),
    /requires macOS/,
  );
});

test(
  "unprivileged process inspection confirms owned cleanup while outside signals remain denied",
  { skip: process.platform !== "darwin" },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), "openfactory-sandbox-inspection-"));
    const outside = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"]);
    await once(outside, "spawn");
    try {
      const bin = await preparePrivateProcessInspection(root);
      assert.equal((await stat(path.join(bin, "ps"))).mode & 0o6000, 0);
      const moduleUrl = pathToFileURL(
        path.resolve(__dirname, "../../../../server/src/utils/tree-kill.ts"),
      ).href;
      const source = `
      import { spawn } from 'node:child_process';
      import { once } from 'node:events';
      import { terminateWithTreeKill } from ${JSON.stringify(moduleUrl)};
      const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)']);
      await once(child, 'spawn');
      let outsideSignal = null;
      try { process.kill(Number(process.argv[1]), 'SIGTERM'); }
      catch (error) { outsideSignal = error.code; }
      const exited = once(child, 'exit');
      const result = await terminateWithTreeKill(child, { gracefulTimeoutMs: 2000, forceTimeoutMs: 1000 });
      const [code, signal] = await exited;
      console.log(JSON.stringify({ outsideSignal, result, code, signal }));
    `;
      const launch = withPrivateProcessSignalBoundary({
        command: process.execPath,
        args: ["--import", "tsx", "--input-type=module", "-e", source, String(outside.pid)],
      });
      const { stdout } = await promisify(execFile)(launch.command, launch.args, {
        timeout: 10000,
        env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
      });
      assert.deepEqual(JSON.parse(stdout), {
        outsideSignal: "EPERM",
        result: "terminated",
        code: null,
        signal: "SIGTERM",
      });
      assert.equal(outside.exitCode, null);
      assert.equal(outside.signalCode, null);
    } finally {
      if (outside.exitCode === null && outside.signalCode === null) {
        const stopped = once(outside, "exit");
        outside.kill("SIGTERM");
        await stopped;
      }
      await rm(root, { recursive: true, force: true });
    }
  },
);
