import assert from "node:assert/strict";
import { posix } from "node:path";
import { createOwnership, launchOwned } from "./owned-launch.mjs";
/** @typedef {import('./parser.mjs').Present} Present */
/** @typedef {import('./native-boundary.mjs').Owner} Owner */
/** @typedef {import('./native-boundary.mjs').NativeOriginal & {stdout:import('node:stream').Readable,stderr:import('node:stream').Readable,stdin:import('node:stream').Writable,pid?:number,exitCode:number|null,signalCode:string|null}} Child */
/** @typedef {import('./owned-launch.mjs').OwnedRecord<Child>} Owned */
/** @typedef {{command:string,arguments:string[],cwd:string,hostEnvironment:Record<string,string>,detached:true,shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']}} WorkerSpec */
/** @typedef {{lane:'work'|'cleanup',resolve:(lease:object)=>Owner|undefined,aborted:()=>boolean,end:number,spawnAdmission:()=>void}} NativeFactoryInput */
/** @typedef {{identity:(lease:object)=>Promise<import('./native-boundary.mjs').Result<import('./parser.mjs').Row|import('./parity.mjs').GroupView>>,exactGroup:(lease:object)=>Promise<import('./native-boundary.mjs').Result<import('./parser.mjs').Row|import('./parity.mjs').GroupView>>,emptyGroup:(lease:object)=>Promise<import('./native-boundary.mjs').Result<import('./parser.mjs').Row|import('./parity.mjs').GroupView>>,dispose:()=>Promise<{cleaned:boolean,cleanupIncomplete:boolean}>}} Boundary */
/** @typedef {{cleaned:boolean,reason?:string}} Cleanup */
/** @typedef {{runId:string,state:'reserved'|'admitting'|'live'|'cleanup'|'cleaned'|'quarantined',lease:object,record?:Owned,spawnCalled:boolean,rejectedBeforeSpawn:boolean,baseline?:Present,cleanupPromise?:Promise<Cleanup>,phaseEnds?:{eof:number,term:number,kill:number},stdoutEnded:boolean,stderrEnded:boolean,streamFailed:boolean,cleanupBytes:number,cleanupBound:boolean,inputEnded:boolean,termSpent:boolean,killSpent:boolean}} Entry */
/** @typedef {{command:string,arguments:string[],runId:string,cwd:string,hostEnvironment:Record<string,string>,stdin:string,signal:AbortSignal}} Request */
/** @typedef {{enabled:false}|{enabled:true,term:(lease:object,end:number)=>Promise<{sent:boolean,reason:string|null}>,kill:(lease:object,end:number)=>Promise<{sent:boolean,reason:string|null}>,facts?:()=>unknown}} SignalPolicy */
/** @typedef {{resolveCleanup:(lease:object)=>Owner|undefined,baseline:(lease:object)=>Present|undefined,observeIdentity:(lease:object)=>Promise<Present>,observeExactGroup:(lease:object)=>Promise<import('./parity.mjs').GroupView>,now:()=>number,jobEnd:number,cleanupAborted:()=>boolean}} SignalFactoryInput */
/** @param {{helper:{path:string,sha256:string},workerModule:{path:string,sha256:string},nativeResources:{path:string,sha256:string}[],wrapperEnv:Record<string,string>,privateTmpRoot:string,uid:number,parentPid:number,jobEnd:number,workEnd:number,phaseWindows:{eofMs:number,termMs:number,killMs:number},now:()=>number,wait:(promise:Promise<unknown>,end:number)=>Promise<unknown>,sleep:(ms:number,end:number)=>Promise<void>,filesystem:{realpath:(path:string)=>Promise<string>,lstat:(path:string)=>Promise<{directory:boolean,symlink:boolean,uid:number,mode:number}>,hash:(path:string)=>Promise<string>},spawn:(spec:WorkerSpec)=>Child,nativeFactory:(input:NativeFactoryInput)=>Boundary,signalPolicy?:{enabled:false},signalPolicyFactory?:(input:SignalFactoryInput)=>SignalPolicy}} ports */
export function createWorkerAuthority(ports) {
  const { jobEnd, workEnd, uid, parentPid } = ports;
  assert(Number.isSafeInteger(jobEnd) && Number.isSafeInteger(workEnd) && workEnd < jobEnd);
  assert.deepEqual(ports.phaseWindows, { eofMs: 1000, termMs: 2000, killMs: 2000 });
  const helper = Object.freeze({ ...ports.helper }),
    module = Object.freeze({ ...ports.workerModule }),
    tmp = ports.privateTmpRoot;
  assert(tmp.startsWith("/") && posix.normalize(tmp) === tmp && tmp !== "/");
  const expectedEnv = Object.freeze({ ...ports.wrapperEnv, UV_THREADPOOL_SIZE: "1" });
  assert(!("NODE_OPTIONS" in expectedEnv));
  const resources = [helper, module, ...ports.nativeResources.map((r) => Object.freeze({ ...r }))];
  assert(resources.length === 4);
  for (const r of resources)
    assert(
      r.path.startsWith("/") &&
        posix.normalize(r.path) === r.path &&
        /^[a-f0-9]{64}$/.test(r.sha256),
    );
  const args = Object.freeze([
    "--max-old-space-size=1024",
    "--max-semi-space-size=8",
    "--v8-pool-size=1",
    "--expose-gc",
    "--stack_size=2048",
    module.path,
  ]);
  /** @type {Map<string,Entry>} */ const entries = new Map();
  /** @type {WeakMap<object,Entry>} */ const leases = new WeakMap();
  /** @type {import('./owned-launch.mjs').Ownership<Child>} */ const ownership = createOwnership();
  let state = "new",
    closed = false,
    workCancelled = false,
    everLaunched = false,
    nativeAttempts = 0,
    phase = "new";
  /** @type {{code:string,phase:string}|null} */ let firstFailure = null;
  /** @type {Promise<unknown>} */ let nativeTail = Promise.resolve();
  /** @type {Set<Promise<unknown>>} */ const pending = new Set();
  /** @type {Promise<{cleaned:boolean}>|undefined} */ let disposePromise;
  /** @type {{signal:AbortSignal,handler:()=>void}[]} */ const signals = [];
  /** @param {string} code */ function error(code) {
    firstFailure ??= { code, phase };
    return new Error(code);
  }
  function workFence() {
    if (closed) throw error("closed");
    if (workCancelled) throw error("cancelled");
    if (ports.now() >= workEnd || ports.now() >= jobEnd) throw error("deadline");
  }
  function cleanupFence() {
    if (ports.now() >= jobEnd) throw error("cleanup-deadline");
  }
  /** @param {Entry} entry */ function live(entry) {
    return (
      !!entry.record &&
      entry.record.captured &&
      !entry.record.closed &&
      !entry.record.exited &&
      !entry.record.failed &&
      entry.record.child.exitCode === null &&
      entry.record.child.signalCode === null
    );
  }
  /** @param {object} lease @param {'work'|'cleanup'} lane @returns {Owner|undefined} */ function resolve(
    lease,
    lane,
  ) {
    const entry = leases.get(lease);
    if (
      !entry?.record ||
      (lane === "work" && entry.state !== "admitting" && entry.state !== "live") ||
      (lane === "cleanup" && entry.state !== "cleanup")
    )
      return undefined;
    const r = entry.record;
    assert(r.child.pid);
    return {
      pid: r.child.pid,
      groupPid: r.child.pid,
      role: "semantic-worker",
      command: helper.path,
      captured: r.captured,
      live: live(entry),
      exited: r.exited,
      closed: r.closed,
      failed: r.failed,
    };
  }
  /** @param {'work'|'cleanup'} lane */ function spawnAdmission(lane) {
    if (lane === "work") workFence();
    else cleanupFence();
    assert(nativeAttempts < 32, "native-budget");
    nativeAttempts++;
  }
  const workBoundary = ports.nativeFactory({
    lane: "work",
    resolve: (lease) => resolve(lease, "work"),
    aborted: () => closed || workCancelled || ports.now() >= workEnd,
    end: workEnd,
    spawnAdmission: () => spawnAdmission("work"),
  });
  const cleanupBoundary = ports.nativeFactory({
    lane: "cleanup",
    resolve: (lease) => resolve(lease, "cleanup"),
    aborted: () => ports.now() >= jobEnd,
    end: jobEnd,
    spawnAdmission: () => spawnAdmission("cleanup"),
  });
  /** @template T @param {Promise<T>} promise @returns {Promise<T>} */ async function bounded(
    promise,
  ) {
    const value = await ports.wait(promise, jobEnd);
    return /** @type {T} */ (value);
  }
  /** @template T @param {Promise<T>} promise @returns {Promise<T>} */ async function workWait(
    promise,
  ) {
    const value = await ports.wait(promise, workEnd);
    workFence();
    return /** @type {T} */ (value);
  }
  /** @template T @param {Promise<T>} promise */ function track(promise) {
    pending.add(promise);
    void promise.then(
      () => pending.delete(promise),
      () => pending.delete(promise),
    );
    return promise;
  }
  /** @param {'work'|'cleanup'} lane @param {'identity'|'exactGroup'|'emptyGroup'} op @param {Entry} entry */ function native(
    lane,
    op,
    entry,
  ) {
    const run = async () => {
      if (lane === "work") workFence();
      else cleanupFence();
      const boundary = lane === "work" ? workBoundary : cleanupBoundary;
      const query = boundary[op](entry.lease);
      const result = /** @type {Awaited<typeof query>} */ (
        await ports.wait(query, lane === "work" ? workEnd : jobEnd)
      );
      if (lane === "work") workFence();
      else cleanupFence();
      if (!result.ok) throw error("native-observation");
      return result.value;
    };
    const value = nativeTail.then(run);
    nativeTail = value.then(
      () => undefined,
      () => undefined,
    );
    return value;
  }
  const signalPolicy =
    ports.signalPolicyFactory?.({
      resolveCleanup: (lease) => resolve(lease, "cleanup"),
      baseline: (lease) => {
        const entry = leases.get(lease);
        return entry?.state === "cleanup" && entry.baseline
          ? structuredClone(entry.baseline)
          : undefined;
      },
      observeIdentity: async (lease) => {
        const entry = leases.get(lease);
        assert(entry && entry.state === "cleanup");
        const row = await native("cleanup", "identity", entry);
        assert("pid" in row && row.state === "present");
        return /** @type {Present} */ (row);
      },
      observeExactGroup: async (lease) => {
        const entry = leases.get(lease);
        assert(entry && entry.state === "cleanup");
        const row = await native("cleanup", "exactGroup", entry);
        assert("groupPid" in row && row.state === "exact");
        return /** @type {import('./parity.mjs').GroupView} */ (row);
      },
      now: ports.now,
      jobEnd,
      cleanupAborted: () => ports.now() >= jobEnd,
    }) ?? Object.freeze({ enabled: /** @type {const} */ (false) });
  /** @param {Entry} entry */ function eof(entry) {
    if (!entry.record || entry.inputEnded) return;
    entry.inputEnded = true;
    try {
      entry.record.child.stdin.end();
    } catch {
      entry.streamFailed = true;
    }
  }
  function abort() {
    workCancelled = true;
    for (const entry of entries.values())
      if (entry.record) {
        eof(entry);
        void cleanup(entry).then(
          () => undefined,
          () => undefined,
        );
      }
  }
  /** @param {AbortSignal|undefined} signal */ function bindSignal(signal) {
    if (signal === undefined) return;
    if (
      typeof signal !== "object" ||
      signal === null ||
      typeof signal.aborted !== "boolean" ||
      typeof signal.addEventListener !== "function" ||
      typeof signal.removeEventListener !== "function"
    )
      throw error("invalid-signal");
    if (signal.aborted) {
      abort();
      throw error("cancelled");
    }
    if (!signals.some((r) => r.signal === signal)) {
      signal.addEventListener("abort", abort, { once: true });
      signals.push({ signal, handler: abort });
    }
  }
  /** @param {string} path */ async function validateDirectory(path) {
    workFence();
    assert.equal(await workWait(ports.filesystem.realpath(path)), path);
    workFence();
    const info = await workWait(ports.filesystem.lstat(path));
    workFence();
    assert(info.directory && !info.symlink && info.uid === uid && (info.mode & 0o777) === 0o700);
  }
  async function validateResources() {
    await validateDirectory(tmp);
    for (const resource of resources) {
      workFence();
      assert.equal(await workWait(ports.filesystem.realpath(resource.path)), resource.path);
      workFence();
      assert.equal(await workWait(ports.filesystem.hash(resource.path)), resource.sha256);
      workFence();
    }
  }
  function retainedWorker() {
    assert(everLaunched && state === "live" && entries.size === 1);
    const [entry] = entries.values();
    assert(
      entry &&
        entry.state === "live" &&
        entry.baseline &&
        !entry.cleanupPromise &&
        !entry.inputEnded &&
        !entry.streamFailed &&
        !entry.stdoutEnded &&
        !entry.stderrEnded &&
        live(entry),
    );
    return entry;
  }
  /** @param {{signal?:AbortSignal}} [options] */ function prepare(options = {}) {
    return track(
      (async () => {
        phase = "prepare";
        try {
          assert(options && typeof options === "object");
          assert(Object.keys(options).every((key) => key === "signal"));
          bindSignal(options.signal);
          workFence();
          // The vendor prepares every source while retaining one sequential worker.
          const retained = everLaunched ? retainedWorker() : undefined;
          await validateResources();
          workFence();
          if (retained) {
            assert.equal(retainedWorker(), retained);
            phase = "live";
            return;
          }
          assert(!everLaunched);
          state = "prepared";
        } catch {
          throw error(
            workCancelled ? "cancelled" : ports.now() >= workEnd ? "deadline" : "prepare-refused",
          );
        }
      })(),
    );
  }
  /** @param {unknown} input @returns {Request} */ function snapshot(input) {
    assert(input && typeof input === "object" && !Array.isArray(input));
    const request = /** @type {Request} */ (input);
    assert.deepEqual(Object.keys(request).sort(), [
      "arguments",
      "command",
      "cwd",
      "hostEnvironment",
      "runId",
      "signal",
      "stdin",
    ]);
    assert(typeof request.runId === "string");
    return {
      ...request,
      arguments: [...request.arguments],
      hostEnvironment: { ...request.hostEnvironment },
    };
  }
  /** @param {string} run */ function validRun(run) {
    return /^rea-javascript-analysis-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      run,
    );
  }
  /** @param {Entry} entry @returns {Promise<Present>} */ async function baseline(entry) {
    const before = await native("work", "identity", entry);
    assert("pid" in before && "state" in before && before.state === "present");
    const first = /** @type {Present} */ (before);
    assert(entry.record?.child.pid);
    assert(
      first.pid === entry.record.child.pid &&
        first.ppid === parentPid &&
        first.pgid === first.pid &&
        first.sid === first.pid &&
        first.pathHex === Buffer.from(helper.path).toString("hex"),
    );
    const group = await native("work", "exactGroup", entry);
    assert("groupPid" in group && group.state === "exact" && group.groupPid === first.pid);
    assert.deepEqual(group.members, [first.pid]);
    const after = await native("work", "identity", entry);
    assert.deepEqual(after, first);
    assert(live(entry));
    return structuredClone(first);
  }
  /** @param {unknown} input */ function launch(input) {
    /** @type {Entry|undefined} */ let entry;
    const operation = (async () => {
      phase = "launch-validation";
      try {
        assert(
          input &&
            typeof input === "object" &&
            "runId" in input &&
            typeof input.runId === "string" &&
            validRun(input.runId),
        );
        const runId = input.runId;
        assert(!entries.has(runId));
        entry = {
          runId,
          state: "reserved",
          lease: Object.freeze({}),
          spawnCalled: false,
          rejectedBeforeSpawn: true,
          stdoutEnded: false,
          stderrEnded: false,
          streamFailed: false,
          cleanupBytes: 0,
          cleanupBound: false,
          inputEnded: false,
          termSpent: false,
          killSpent: false,
        };
        entries.set(runId, entry);
        leases.set(entry.lease, entry);
        const request = snapshot(input);
        workFence();
        assert(state === "prepared" && !everLaunched);
        everLaunched = true;
        state = "admitting";
        bindSignal(request.signal);
        assert.equal(request.command, helper.path);
        assert.deepEqual(request.arguments, args);
        assert.equal(request.stdin, "pipe");
        assert.deepEqual(request.hostEnvironment, expectedEnv);
        assert(
          typeof request.cwd === "string" &&
            posix.dirname(request.cwd) === tmp &&
            posix.normalize(request.cwd) === request.cwd &&
            /^rea-javascript-analysis-[A-Za-z0-9]{6}$/.test(posix.basename(request.cwd)),
        );
        await validateDirectory(request.cwd);
        await validateResources();
        workFence();
        entry.state = "admitting";
        entry.rejectedBeforeSpawn = false;
        phase = "worker-acquisition";
        const current = entry;
        const record = launchOwned({
          ownership,
          kind: "leader",
          admit: workFence,
          spawn: () => {
            current.spawnCalled = true;
            return ports.spawn({
              command: helper.path,
              arguments: [...args],
              cwd: request.cwd,
              hostEnvironment: { ...expectedEnv, REA_PROCESS_RUN_ID: request.runId },
              detached: true,
              shell: false,
              windowsHide: true,
              stdio: ["pipe", "pipe", "pipe"],
            });
          },
          bind: (record) => {
            current.record = record;
            const fault = () => {
              current.streamFailed = true;
            };
            record.child.stdin.on("error", fault);
            record.child.stdout.on("error", fault);
            record.child.stderr.on("error", fault);
            record.child.stdout.once("end", () => {
              current.stdoutEnded = true;
            });
            record.child.stderr.once("end", () => {
              current.stderrEnded = true;
            });
            assert(
              record.child.stdout.readableFlowing === null &&
                record.child.stderr.readableFlowing === null,
              "already-flowing",
            );
          },
        });
        entry.record = record;
        assert(record.child.pid && record.child.pid > 1);
        workFence();
        phase = "native-baseline";
        entry.baseline = await baseline(entry);
        workFence();
        entry.state = "live";
        state = "live";
        phase = "live";
        return {
          process: record.child,
          ownership: Object.freeze({
            runId: request.runId,
            leaderPid: record.child.pid,
            processGroupId: record.child.pid,
            expectedParentPid: parentPid,
          }),
          cleanup: () => cleanup(current),
        };
      } catch {
        if (entry) {
          entry.record ??= ownership.records.find(
            (record) =>
              !Array.from(entries.values()).some((e) => e !== entry && e.record === record),
          );
          if (entry.spawnCalled && !entry.cleanupPromise) {
            entry.state = "quarantined";
            state = "quarantined";
          } else if (!entry.spawnCalled) entry.rejectedBeforeSpawn = true;
        }
        throw error(
          workCancelled ? "cancelled" : ports.now() >= workEnd ? "deadline" : "launch-refused",
        );
      }
    })();
    return track(operation);
  }
  /** @param {Entry} entry */ function drain(entry) {
    if (entry.cleanupBound || !entry.record) return;
    entry.cleanupBound = true;
    const count = (/** @type {unknown} */ chunk) => {
      if (typeof chunk === "string" || Buffer.isBuffer(chunk))
        entry.cleanupBytes = Math.min(262145, entry.cleanupBytes + Buffer.byteLength(chunk));
      else entry.streamFailed = true;
      if (entry.cleanupBytes > 262144) entry.streamFailed = true;
    };
    entry.record.child.stdout.on("data", count);
    entry.record.child.stderr.on("data", count);
    entry.record.child.stdout.resume();
    entry.record.child.stderr.resume();
  }
  /** @param {Entry} entry @returns {Promise<Cleanup>} */ function cleanup(entry) {
    if (entry.cleanupPromise) return entry.cleanupPromise;
    entry.cleanupPromise = (async () => {
      phase = "cleanup";
      if (!entry.record) {
        const zero = entry.rejectedBeforeSpawn && !entry.spawnCalled;
        entry.state = zero ? "cleaned" : "quarantined";
        return { cleaned: zero, ...(zero ? {} : { reason: "ambiguous-acquisition" }) };
      }
      entry.state = "cleanup";
      state = "cleanup";
      const start = ports.now();
      entry.phaseEnds ??= {
        eof: Math.min(jobEnd, start + 1000),
        term: Math.min(jobEnd, start + 3000),
        kill: Math.min(jobEnd, start + 5000),
      };
      try {
        cleanupFence();
        drain(entry);
        eof(entry);
        const r = entry.record;
        try {
          await ports.wait(r.done, entry.phaseEnds.eof);
        } catch {}
        if (!r.closed && !r.exited) {
          if (!signalPolicy.enabled) throw error("signals-disabled");
          assert(live(entry) && entry.baseline);
          entry.termSpent = true;
          const term = await ports.wait(
            signalPolicy.term(entry.lease, entry.phaseEnds.term),
            entry.phaseEnds.term,
          );
          cleanupFence();
          if (!(typeof term === "object" && term !== null && "sent" in term && term.sent === true))
            throw error("term-refused");
          try {
            await ports.wait(r.done, entry.phaseEnds.term);
          } catch {}
          if (!r.closed && !r.exited) {
            assert(live(entry) && !entry.killSpent);
            entry.killSpent = true;
            const kill = await ports.wait(
              signalPolicy.kill(entry.lease, entry.phaseEnds.kill),
              entry.phaseEnds.kill,
            );
            cleanupFence();
            if (
              !(typeof kill === "object" && kill !== null && "sent" in kill && kill.sent === true)
            )
              throw error("kill-refused");
            try {
              await ports.wait(r.done, entry.phaseEnds.kill);
            } catch {}
          }
        }
        if (!r.closed) await bounded(r.done);
        cleanupFence();
        assert(
          r.closed &&
            r.exited &&
            r.captured &&
            !r.failed &&
            !entry.streamFailed &&
            entry.stdoutEnded &&
            entry.stderrEnded,
        );
        for (let frame = 0; frame < 2; frame++) {
          const absent = await native("cleanup", "identity", entry);
          assert("pid" in absent && absent.pid === r.child.pid && absent.state === "absent");
          if (frame === 0) {
            await bounded(ports.sleep(50, jobEnd));
            cleanupFence();
          }
        }
        for (let frame = 0; frame < 2; frame++) {
          const empty = await native("cleanup", "emptyGroup", entry);
          assert("groupPid" in empty && empty.groupPid === r.child.pid && empty.state === "empty");
          if (frame === 0) {
            await bounded(ports.sleep(50, jobEnd));
            cleanupFence();
          }
        }
        entry.state = "cleaned";
        state = "cleaned";
        return { cleaned: true };
      } catch {
        entry.state = "quarantined";
        state = "quarantined";
        return { cleaned: false, reason: "cleanup-incomplete" };
      }
    })();
    return entry.cleanupPromise;
  }
  /** @param {{runId:string}} request */ async function recoverAcquisition(request) {
    assert(
      request &&
        typeof request === "object" &&
        Object.keys(request).length === 1 &&
        typeof request.runId === "string",
    );
    const entry = entries.get(request.runId);
    if (!entry) return { cleaned: false, reason: "unknown-acquisition" };
    return cleanup(entry);
  }
  function dispose() {
    if (disposePromise) return disposePromise;
    closed = true;
    state = "disposed";
    for (const entry of entries.values())
      if (entry.record) {
        eof(entry);
        void cleanup(entry).then(
          () => undefined,
          () => undefined,
        );
      }
    disposePromise = (async () => {
      let joined = true;
      try {
        await bounded(Promise.allSettled(pending));
      } catch {
        joined = false;
      }
      const results = await Promise.all([...entries.values()].map(cleanup));
      let nativeClean = false;
      const laneDisposals = Promise.allSettled([
        Promise.resolve().then(() => workBoundary.dispose()),
        Promise.resolve().then(() => cleanupBoundary.dispose()),
      ]);
      let serialJoined = true;
      try {
        await bounded(nativeTail);
      } catch {
        serialJoined = false;
      }
      try {
        const values = await bounded(laneDisposals);
        nativeClean =
          serialJoined &&
          values.every((value) => value.status === "fulfilled" && value.value.cleaned === true);
      } catch {}
      for (const row of signals) row.signal.removeEventListener("abort", row.handler);
      const reconciled =
        ownership.attempts.filter((a) => a.originalReturned).length === ownership.records.length;
      state = "disposed";
      return {
        cleaned:
          joined &&
          nativeClean &&
          reconciled &&
          results.every((r) => r.cleaned === true) &&
          !ownership.failures.some((f) => f.stage === "spawn-call"),
      };
    })();
    return disposePromise;
  }
  function receipt() {
    return {
      state,
      phase,
      firstFailure,
      closed,
      workCancelled,
      signalPolicyEnabled: signalPolicy.enabled,
      signalFacts: signalPolicy.enabled ? (signalPolicy.facts?.() ?? null) : null,
      nativeAttempts,
      workerAttempts: ownership.attempts,
      workerFailures: ownership.failures,
      runs: [...entries.values()].map((e) => ({
        runId: e.runId,
        state: e.state,
        spawnCalled: e.spawnCalled,
        rejectedBeforeSpawn: e.rejectedBeforeSpawn,
        pid: e.record?.child.pid ?? null,
        captured: e.record?.captured ?? false,
        closed: e.record?.closed ?? false,
        exited: e.record?.exited ?? false,
        code: e.record?.code ?? null,
        signal: e.record?.signal ?? null,
        phaseEnds: e.phaseEnds ?? null,
        termSpent: e.termSpent,
        killSpent: e.killSpent,
        stdoutEnded: e.stdoutEnded,
        stderrEnded: e.stderrEnded,
        cleanupBytes: e.cleanupBytes,
        streamFailed: e.streamFailed,
        baseline: e.baseline ?? null,
      })),
    };
  }
  return Object.freeze({ prepare, launch, recoverAcquisition, dispose, receipt });
}
