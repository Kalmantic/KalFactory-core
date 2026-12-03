import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import { createWorkerAuthority } from "./reviewed/worker-authority.mjs";

const firstRunId =
  "rea-javascript-analysis-12345678-1234-4234-8234-123456789abc-abcdefab-1234-4234-9234-abcdefabcdef";
const secondRunId = firstRunId.replace("abcdefab", "abcdefac");

class Original extends EventEmitter {
  pid = 41;
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  exitCode = null;
  signalCode = null;

  constructor() {
    super();
    this.stdin.once("finish", () => {
      const afterEnd = (stream) =>
        stream.readableEnded
          ? Promise.resolve()
          : new Promise((resolve) => stream.once("end", resolve));
      const drained = Promise.all([afterEnd(this.stdout), afterEnd(this.stderr)]);
      this.stdout.end();
      this.stderr.end();
      this.exitCode = 0;
      this.emit("exit", 0, null);
      void drained.then(() => this.emit("close", 0, null));
    });
  }
}

function setup() {
  let clock = 1;
  let nextHashAction = null;
  const children = [];
  const signal = new AbortController();
  const resources = {
    "/job/helper": "a".repeat(64),
    "/job/worker.js": "b".repeat(64),
    "/job/observer": "c".repeat(64),
    "/job/group-observer": "d".repeat(64),
  };
  const config = {
    helper: { path: "/job/helper", sha256: resources["/job/helper"] },
    workerModule: { path: "/job/worker.js", sha256: resources["/job/worker.js"] },
    nativeResources: [
      { path: "/job/observer", sha256: resources["/job/observer"] },
      { path: "/job/group-observer", sha256: resources["/job/group-observer"] },
    ],
    wrapperEnv: { PATH: "/usr/bin:/bin", TMPDIR: "/job/tmp", ELECTRON_RUN_AS_NODE: "1" },
    privateTmpRoot: "/job/tmp",
    uid: 501,
    parentPid: 7,
    jobEnd: 10000,
    workEnd: 8000,
    phaseWindows: { eofMs: 1000, termMs: 2000, killMs: 2000 },
    now: () => clock,
    wait: async (promise, end) => {
      const value = await promise;
      assert(clock < end);
      return value;
    },
    sleep: async (ms, end) => {
      clock += ms;
      assert(clock < end);
    },
    filesystem: {
      realpath: async (path) => path,
      lstat: async () => ({ directory: true, symlink: false, uid: 501, mode: 0o700 }),
      hash: async (path) => {
        const action = nextHashAction;
        nextHashAction = null;
        if (action) await action();
        return resources[path];
      },
    },
    spawn: () => {
      const child = new Original();
      children.push(child);
      child.stdout.write('{"kind":"ready"}\n');
      return child;
    },
    nativeFactory: (input) => {
      const observe = async (lease, operation) => {
        input.spawnAdmission();
        const owner = input.resolve(lease);
        assert(owner);
        if (operation === "identity")
          return {
            ok: true,
            value: owner.closed
              ? { pid: owner.pid, state: "absent" }
              : {
                  pid: owner.pid,
                  state: "present",
                  ppid: 7,
                  pgid: owner.pid,
                  sid: owner.pid,
                  startSeconds: "100",
                  startMicroseconds: "1",
                  pathHex: Buffer.from("/job/helper").toString("hex"),
                },
          };
        return {
          ok: true,
          value: {
            schemaVersion: 2,
            mode: operation,
            groupPid: owner.groupPid,
            state: operation,
            ...(operation === "exact" ? { members: [owner.pid] } : {}),
          },
        };
      };
      return {
        identity: (lease) => observe(lease, "identity"),
        exactGroup: (lease) => observe(lease, "exact"),
        emptyGroup: (lease) => observe(lease, "empty"),
        dispose: async () => ({ cleaned: true, cleanupIncomplete: false }),
      };
    },
    signalPolicy: { enabled: false },
  };
  const authority = createWorkerAuthority(config);
  const request = (runId) => ({
    command: "/job/helper",
    arguments: [
      "--max-old-space-size=1024",
      "--max-semi-space-size=8",
      "--v8-pool-size=1",
      "--expose-gc",
      "--stack_size=2048",
      "/job/worker.js",
    ],
    runId,
    cwd: "/job/tmp/rea-javascript-analysis-ABC123",
    hostEnvironment: { ...config.wrapperEnv, UV_THREADPOOL_SIZE: "1" },
    stdin: "pipe",
    signal: signal.signal,
  });
  return {
    authority,
    children,
    request,
    signal,
    onNextHash: (action) => {
      nextHashAction = action;
    },
    changeHash: (path, hash) => {
      resources[path] = hash;
    },
    setClock: (value) => {
      clock = value;
    },
  };
}

async function withLiveWorker(check) {
  const fixture = setup();
  let launched;
  try {
    await fixture.authority.prepare({ signal: fixture.signal.signal });
    launched = await fixture.authority.launch(fixture.request(firstRunId));
    await check(fixture, launched);
  } finally {
    if (launched) await launched.cleanup();
    await fixture.authority.dispose();
    if (launched) {
      assert.equal(launched.process.stdin.writableEnded, true);
      assert.equal(launched.process.exitCode, 0);
    }
  }
}

test("repeat prepare keeps the same live sequential worker without another launch permit", async () => {
  const { authority, children, request } = setup();
  let launched;
  try {
    await authority.prepare();
    launched = await authority.launch(request(firstRunId));
    assert.equal(launched.process, children[0]);
    assert.equal(authority.receipt().nativeAttempts, 3);

    await authority.prepare();
    const after = authority.receipt();
    assert.equal(after.state, "live");
    assert.equal(after.phase, "live");
    assert.equal(after.nativeAttempts, 3);
    assert.equal(after.workerAttempts.length, 1);
    assert.equal(children.length, 1);
    assert.equal(launched.process, children[0]);

    await assert.rejects(authority.launch(request(secondRunId)));
    assert.equal(children.length, 1);
  } finally {
    if (launched) assert.deepEqual(await launched.cleanup(), { cleaned: true });
    assert.deepEqual(await authority.dispose(), { cleaned: true });
  }
});

test("concurrent repeat preparations retain one live original and no new native observation", async () => {
  await withLiveWorker(async ({ authority, children, signal }) => {
    await Promise.all([
      authority.prepare({ signal: signal.signal }),
      authority.prepare({ signal: signal.signal }),
    ]);
    const receipt = authority.receipt();
    assert.equal(receipt.state, "live");
    assert.equal(receipt.phase, "live");
    assert.equal(receipt.nativeAttempts, 3);
    assert.equal(receipt.workerAttempts.length, 1);
    assert.equal(children.length, 1);
  });
});

test("resource drift during repeat preparation refuses without a new worker", async () => {
  await withLiveWorker(async ({ authority, changeHash, children }) => {
    changeHash("/job/worker.js", "f".repeat(64));
    await assert.rejects(authority.prepare(), /prepare-refused/u);
    assert.equal(authority.receipt().nativeAttempts, 3);
    assert.equal(children.length, 1);
  });
});

test("cancellation at awaited hash refuses repeat preparation", async () => {
  await withLiveWorker(async ({ authority, children, onNextHash, signal }) => {
    onNextHash(() => signal.abort());
    await assert.rejects(authority.prepare({ signal: signal.signal }), /cancelled/u);
    assert.equal(children.length, 1);
  });
});

test("work deadline at awaited hash refuses repeat preparation", async () => {
  await withLiveWorker(async ({ authority, children, onNextHash, setClock }) => {
    onNextHash(() => setClock(8000));
    await assert.rejects(authority.prepare(), /deadline/u);
    assert.equal(children.length, 1);
  });
});

test("worker exit observed during repeat validation refuses preparation", async () => {
  await withLiveWorker(async ({ authority, children, onNextHash }) => {
    onNextHash(() => {
      children[0].exitCode = 0;
    });
    await assert.rejects(authority.prepare(), /prepare-refused/u);
    assert.equal(children.length, 1);
  });
});

test("stream failure during repeat validation refuses preparation", async () => {
  await withLiveWorker(async ({ authority, children, onNextHash }) => {
    onNextHash(() => {
      children[0].stdout.emit("error", new Error("controlled-stream-failure"));
    });
    await assert.rejects(authority.prepare(), /prepare-refused/u);
    assert.equal(children.length, 1);
  });
});

test("recorded stdout EOF during repeat validation refuses preparation", async () => {
  await withLiveWorker(async ({ authority, children, onNextHash }) => {
    onNextHash(async () => {
      const stream = children[0].stdout;
      const ended = new Promise((resolve) => stream.once("end", resolve));
      stream.resume();
      stream.end();
      await ended;
      assert.equal(authority.receipt().runs[0].stdoutEnded, true);
      assert.equal(children[0].exitCode, null);
    });
    await assert.rejects(authority.prepare(), /prepare-refused/u);
    assert.equal(children.length, 1);
  });
});

test("recorded stderr EOF during repeat validation refuses preparation", async () => {
  await withLiveWorker(async ({ authority, children, onNextHash }) => {
    onNextHash(async () => {
      const stream = children[0].stderr;
      const ended = new Promise((resolve) => stream.once("end", resolve));
      stream.resume();
      stream.end();
      await ended;
      assert.equal(authority.receipt().runs[0].stderrEnded, true);
      assert.equal(children[0].exitCode, null);
    });
    await assert.rejects(authority.prepare(), /prepare-refused/u);
    assert.equal(children.length, 1);
  });
});

test("cleanup during repeat validation refuses preparation", async () => {
  await withLiveWorker(async ({ authority, children, onNextHash }, launched) => {
    onNextHash(() => {
      void launched.cleanup();
    });
    await assert.rejects(authority.prepare(), /prepare-refused/u);
    assert.equal(children.length, 1);
  });
});

test("dispose during repeat validation refuses preparation", async () => {
  await withLiveWorker(async ({ authority, children, onNextHash }) => {
    onNextHash(() => {
      void authority.dispose();
    });
    await assert.rejects(authority.prepare(), /prepare-refused/u);
    assert.equal(children.length, 1);
  });
});

test("stale initial prepare cannot reset a later live worker to prepared", async () => {
  const fixture = setup();
  const { authority, children, onNextHash, request } = fixture;
  let release;
  let entered;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const held = new Promise((resolve) => {
    entered = resolve;
  });
  onNextHash(async () => {
    entered();
    await gate;
  });
  let launched;
  const stale = authority.prepare();
  try {
    await held;
    await authority.prepare();
    launched = await authority.launch(request(firstRunId));
    release();
    await assert.rejects(stale, /prepare-refused/u);
    assert.equal(authority.receipt().state, "live");
    assert.equal(children.length, 1);
  } finally {
    release();
    await stale.catch(() => undefined);
    if (launched) await launched.cleanup();
    await authority.dispose();
    if (launched) {
      assert.equal(launched.process.stdin.writableEnded, true);
      assert.equal(launched.process.exitCode, 0);
    }
  }
});

test("a rejected second launch prevents further preparation", async () => {
  await withLiveWorker(async ({ authority, children, request }) => {
    await authority.prepare();
    await assert.rejects(authority.launch(request(secondRunId)), /launch-refused/u);
    await assert.rejects(authority.prepare(), /prepare-refused/u);
    assert.equal(children.length, 1);
  });
});
