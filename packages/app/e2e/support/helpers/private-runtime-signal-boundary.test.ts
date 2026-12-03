import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { privateRuntimeSignalEnvironment } from "./private-runtime-signal-boundary";

test("runtime isolation refuses unsupported hosts", () => {
  assert.throws(() => privateRuntimeSignalEnvironment(process.env, [], "linux"), /requires macOS/);
  assert.throws(
    () => privateRuntimeSignalEnvironment(process.env, ["relative/plugin.mjs"], "darwin"),
    /absolute entrypoints/,
  );
});

test(
  "compound process-name cleanup stays in one runtime sandbox",
  {
    skip: process.platform !== "darwin",
  },
  async () => {
    const source = `
    import assert from 'node:assert/strict';
    import {spawn} from 'node:child_process';
    import {once} from 'node:events';
    const peer=spawn(process.execPath,['-e','setTimeout(()=>{},20000)']);
    await once(peer,'spawn');
    try {
      // The prefix-based Claude deny missed this real compound command. The OS
      // boundary must protect this controller, its peer and all outside hosts.
      const runtime=spawn('/bin/sh',['-c', 'cd /private/tmp && ' + JSON.stringify(process.execPath) + ' -e "setTimeout(()=>{},20000)" & sleep 0.2; killall node 2>/dev/null || true']);
      const [code,signal]=await once(runtime,'exit');
      assert.equal(peer.exitCode,null); assert.equal(peer.signalCode,null);
      process.kill(peer.pid,0);
      console.log(JSON.stringify({controllerAlive:true,peerAlive:true,runtimeCode:code,runtimeSignal:signal}));
    } finally {
      const exited=once(peer,'exit'); peer.kill('SIGTERM'); await exited;
    }
  `;
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["--input-type=module", "-e", source],
      {
        env: privateRuntimeSignalEnvironment(process.env, []),
        timeout: 10000,
      },
    );
    assert.deepEqual(JSON.parse(stdout), {
      controllerAlive: true,
      peerAlive: true,
      runtimeCode: 0,
      runtimeSignal: null,
    });
  },
);

test(
  "runtime signals cannot stop controllers or peers; controller can reap an owned orphan",
  {
    skip: process.platform !== "darwin",
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), "openfactory-runtime-signals-"));
    const outside = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"]);
    await once(outside, "spawn");
    try {
      const source = `
      import assert from 'node:assert/strict';
      import { spawn, execFile, execFileSync, execSync, spawnSync, fork } from 'node:child_process';
      import { once } from 'node:events';
      import { promisify } from 'node:util';
      import { writeFile, readFile } from 'node:fs/promises';
      const peers = [];
      const alive = pid => { process.kill(pid, 0); };
      try {
        const peer = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)']);
        peers.push(peer); await once(peer, 'spawn');
        const probe = \`let result; try { process.kill(Number(process.argv[1]), 'SIGTERM'); result='allowed'; } catch(e) { result=e.code; } console.log(result);\`;
        for (const pid of [process.pid, peer.pid, Number(process.argv[1])]) {
          const {stdout} = await promisify(execFile)(process.execPath, ['-e', probe, String(pid)]);
          assert.equal(stdout.trim(), 'EPERM'); alive(pid);
        }
        assert.equal(execFileSync(process.execPath, ['-e', probe, String(process.pid)], {encoding:'utf8'}).trim(), 'EPERM');
        const command = [JSON.stringify(process.execPath), '-e', JSON.stringify(probe), process.pid].join(' ');
        assert.equal(execSync(command, {encoding:'utf8'}).trim(), 'EPERM');
        assert.equal(spawnSync(command, {shell:true, encoding:'utf8'}).stdout.trim(), 'EPERM');
        assert.equal((await promisify(execFile)(command, {shell:true})).stdout.trim(), 'EPERM');

        const trustedPath = process.argv[2];
        await writeFile(trustedPath, "import {execFileSync} from 'node:child_process'; process.send(execFileSync(process.execPath, ['-e', " + JSON.stringify(probe) + ", String(process.ppid)], {encoding:'utf8'}).trim());");
        const plugin = fork(trustedPath, [], {execArgv:[], stdio:['ignore','pipe','pipe','ipc']});
        const pluginExited = once(plugin, 'exit');
        assert.deepEqual(await once(plugin, 'message'), ['EPERM', undefined]);
        assert.deepEqual(await pluginExited, [0, null]);

        const orphanFile = process.argv[3];
        const parent = spawn(process.execPath, ['--input-type=module', '-e', \`
          import {spawn} from 'node:child_process';
          import {writeFileSync} from 'node:fs';
          const c=spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], {detached:true,stdio:'ignore'});
          writeFileSync(process.argv[1], String(c.pid)); c.unref();
        \`, orphanFile]);
        assert.deepEqual(await once(parent, 'exit'), [0, null]);
        const orphan = Number(await readFile(orphanFile, 'utf8')); alive(orphan);
        process.kill(orphan, 'SIGKILL');
        let remaining = true;
        for(let i=0; i<100 && remaining; i++) {
          try { alive(orphan); await new Promise(r=>setTimeout(r,20)); }
          catch(e) { assert.equal(e.code, 'ESRCH'); remaining=false; }
        }
        assert.equal(remaining, false);
        console.log(JSON.stringify({outside:'protected',controller:'protected',peer:'protected',ipc:'preserved',orphan:'reaped'}));
      } finally {
        for(const peer of peers) { if(peer.exitCode !== null || peer.signalCode !== null) continue; const exited=once(peer,'exit'); peer.kill('SIGTERM'); await exited; }
      }
    `;
      const plugin = path.join(root, "trusted-plugin.mjs");
      const { stdout } = await promisify(execFile)(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          source,
          String(outside.pid),
          plugin,
          path.join(root, "orphan.pid"),
        ],
        { env: privateRuntimeSignalEnvironment(process.env, [plugin]), timeout: 15000 },
      );
      assert.deepEqual(JSON.parse(stdout), {
        outside: "protected",
        controller: "protected",
        peer: "protected",
        ipc: "preserved",
        orphan: "reaped",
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
