import assert from "node:assert/strict";
import { posix } from "node:path";
import { parseRows } from "./parser.mjs";
import { parseGroupObservation } from "./group-parser.mjs";
import { createOwnership, launchOwned } from "./owned-launch.mjs";
/** @typedef {'cancelled'|'deadline'|'closed'|'resource_mismatch'|'acquisition'|'output_limit'|'native_exit'|'native_protocol'|'cleanup_incomplete'} Code */
/** @typedef {'identity'|'exactGroup'|'emptyGroup'} Operation */
/** @typedef {{command:string,args:string[],cwd:string,env:Record<string,string>,detached:false,stdio:['pipe','pipe','pipe']}} SpawnSpec */
/** @typedef {{pid:number,groupPid:number,role:string,command:string,captured:boolean,live:boolean,exited:boolean,closed:boolean,failed:boolean}} Owner */
/** @typedef {{on:(event:string,listener:(...args:unknown[])=>void)=>unknown,once:(event:string,listener:(...args:unknown[])=>void)=>unknown}} ReadPort */
/** @typedef {{once:(event:string,listener:(...args:unknown[])=>void)=>unknown,stdin:{end:()=>unknown,on:(event:string,listener:(...args:unknown[])=>void)=>unknown},stdout:ReadPort,stderr:ReadPort,pid?:number}} NativeOriginal */
/** @template T @typedef {{ok:true,value:T}|{ok:false,error:Code}} Result */
/** @typedef {{stdout:string,stdoutBytes:number,stderrBytes:number,stdoutEnded:boolean,stderrEnded:boolean,streamFailed:boolean,outputLimit:boolean}} IO */
/** @template {NativeOriginal} T
 * @param {{resources:{identity:{path:string,sha256:string},group:{path:string,sha256:string}},cwd:string,env:Record<string,string>,end:number,now:()=>number,aborted:()=>boolean,resolve:(lease:object)=>Owner|undefined,hash:(path:string)=>Promise<string>,spawn:(spec:SpawnSpec)=>T,wait:(promise:Promise<unknown>,end:number)=>Promise<unknown>}} ports */
export function createNativeBoundary(ports) {
  assert(Number.isSafeInteger(ports.end));
  assert(
    ports.cwd.startsWith("/") && ports.cwd !== "/" && posix.normalize(ports.cwd) === ports.cwd,
  );
  for (const resource of Object.values(ports.resources))
    assert(
      resource.path.startsWith(`${ports.cwd}/`) &&
        posix.normalize(resource.path) === resource.path &&
        /^[a-f0-9]{64}$/.test(resource.sha256),
    );
  const resources = structuredClone(ports.resources),
    env = Object.freeze({ ...ports.env }),
    cwd = ports.cwd,
    end = ports.end;
  assert(Object.values(env).every((value) => typeof value === "string"));
  /** @type {import('./owned-launch.mjs').Ownership<T>} */ const ownership = createOwnership();
  /** @type {Map<import('./owned-launch.mjs').OwnedRecord<T>,IO>} */ const streams = new Map();
  /** @type {WeakMap<object,{pid:number,groupPid:number,role:string,command:string}>} */ const known =
    new WeakMap();
  let closed = false,
    busy = false;
  /** @type {Promise<unknown>|null} */ let active = null;
  /** @type {{code:Code,phase:string}|null} */ let firstFailure = null;
  let phase = "idle";
  /** @param {Code} code */ function fail(code) {
    firstFailure ??= { code, phase };
    closed = true;
    return { ok: /** @type {const} */ (false), error: code };
  }
  /** @param {boolean} [disposing] @returns {Code|null} */ function fence(disposing = false) {
    if (ports.now() >= end) return "deadline";
    if (ports.aborted() && !disposing) return "cancelled";
    if (closed && !disposing) return "closed";
    return null;
  }
  /** @param {object} lease @param {Operation} operation */
  function owner(lease, operation) {
    const value = ports.resolve(lease);
    assert(value && value.captured && !value.failed && value.role === "semantic-worker");
    assert(
      Number.isSafeInteger(value.pid) &&
        value.pid > 1 &&
        value.pid <= 2147483647 &&
        value.groupPid === value.pid &&
        value.command.length > 0,
    );
    const immutable = {
      pid: value.pid,
      groupPid: value.groupPid,
      role: value.role,
      command: value.command,
    };
    const prior = known.get(lease);
    if (prior) assert.deepEqual(immutable, prior);
    else known.set(lease, Object.freeze(immutable));
    if (operation === "emptyGroup") assert(value.exited && value.closed && !value.live);
    else if (operation === "exactGroup") assert(value.live && !value.exited && !value.closed);
    else
      assert(
        (value.live && !value.exited && !value.closed) ||
          (!value.live && value.exited && value.closed),
      );
    return immutable;
  }
  /** @param {object} lease @param {Operation} operation @returns {Promise<Result<import('./parser.mjs').Row|import('./parity.mjs').GroupView>>} */
  async function execute(lease, operation) {
    try {
      phase = "owner-admission";
      const initial = fence();
      if (initial) return fail(initial);
      let identity;
      try {
        identity = owner(lease, operation);
      } catch {
        return fail("resource_mismatch");
      }
      const resource = operation === "identity" ? resources.identity : resources.group;
      phase = "hash-before";
      let digest;
      try {
        digest = await ports.wait(ports.hash(resource.path), end);
      } catch {
        return fail(firstFailure?.code ?? fence() ?? "resource_mismatch");
      }
      const afterHash = fence();
      if (afterHash) return fail(afterHash);
      try {
        assert.equal(digest, resource.sha256);
        assert.deepEqual(owner(lease, operation), identity);
      } catch {
        return fail("resource_mismatch");
      }
      phase = "acquisition";
      /** @type {import('./owned-launch.mjs').OwnedRecord<T>} */ let record;
      try {
        record = launchOwned({
          ownership,
          kind: operation === "identity" ? "observer" : "group-observer",
          admit: () => {
            assert(!fence());
            assert.deepEqual(owner(lease, operation), identity);
          },
          spawn: () =>
            ports.spawn({
              command: resource.path,
              args:
                operation === "identity"
                  ? [String(identity.pid)]
                  : [operation === "exactGroup" ? "exact" : "empty", String(identity.groupPid)],
              cwd,
              env: { ...env },
              detached: false,
              stdio: ["pipe", "pipe", "pipe"],
            }),
          bind: (original) => {
            const io = {
              stdout: "",
              stdoutBytes: 0,
              stderrBytes: 0,
              stdoutEnded: false,
              stderrEnded: false,
              streamFailed: false,
              outputLimit: false,
            };
            streams.set(original, io);
            const streamError = () => {
              io.streamFailed = true;
              closed = true;
              firstFailure ??= { code: "native_protocol", phase: "stream" };
            };
            original.child.stdin.on("error", streamError);
            original.child.stdout.on("error", streamError);
            original.child.stderr.on("error", streamError);
            original.child.stdout.once("end", () => {
              io.stdoutEnded = true;
            });
            original.child.stderr.once("end", () => {
              io.stderrEnded = true;
            });
            original.child.stdout.on("data", (chunk) => {
              if (typeof chunk !== "string" && !Buffer.isBuffer(chunk)) {
                streamError();
                return;
              }
              io.stdoutBytes += Buffer.byteLength(chunk);
              if (io.stdoutBytes > (operation === "identity" ? 24576 : 1024)) {
                io.outputLimit = true;
                closed = true;
                firstFailure ??= { code: "output_limit", phase: "stdout" };
                return;
              }
              io.stdout += chunk.toString();
            });
            original.child.stderr.on("data", (chunk) => {
              if (typeof chunk !== "string" && !Buffer.isBuffer(chunk)) {
                streamError();
                return;
              }
              io.stderrBytes += Buffer.byteLength(chunk);
              if (io.stderrBytes > 1024) io.outputLimit = true;
              closed = true;
              firstFailure ??= {
                code: io.outputLimit ? "output_limit" : "native_protocol",
                phase: "stderr",
              };
            });
            original.child.stdin.end();
          },
        });
      } catch {
        return fail("acquisition");
      }
      phase = "original-close";
      try {
        await ports.wait(record.done, end);
      } catch {
        return fail(ports.now() >= end ? "deadline" : "cleanup_incomplete");
      }
      const postClose = fence();
      if (postClose) return fail(firstFailure?.code ?? postClose);
      if (!record.closed || !record.exited) return fail("cleanup_incomplete");
      const io = streams.get(record);
      if (!io || !io.stdoutEnded || !io.stderrEnded || io.streamFailed)
        return fail("native_protocol");
      if (io.outputLimit) return fail("output_limit");
      if (io.stderrBytes !== 0) return fail("native_protocol");
      if (record.failed || record.code !== 0 || record.signal !== null) return fail("native_exit");
      phase = "hash-after";
      try {
        digest = await ports.wait(ports.hash(resource.path), end);
      } catch {
        return fail(firstFailure?.code ?? fence() ?? "resource_mismatch");
      }
      const postHash = fence();
      if (postHash) return fail(postHash);
      try {
        assert.equal(digest, resource.sha256);
        assert.deepEqual(owner(lease, operation), identity);
      } catch {
        return fail("resource_mismatch");
      }
      phase = "parse";
      try {
        const value =
          operation === "identity"
            ? parseRows(io.stdout, [identity.pid])[0]
            : parseGroupObservation(
                io.stdout,
                operation === "exactGroup" ? "exact" : "empty",
                identity.groupPid,
                operation === "exactGroup" ? [identity.pid] : [],
              );
        const final = fence();
        if (final) return fail(final);
        return { ok: true, value };
      } catch {
        return fail("native_protocol");
      }
    } catch {
      return fail("acquisition");
    } finally {
      busy = false;
    }
  }
  /** @param {object} lease @param {Operation} operation */ function operate(lease, operation) {
    if (busy || closed)
      return Promise.resolve({
        ok: /** @type {const} */ (false),
        error: /** @type {Code} */ ("closed"),
      });
    busy = true;
    const result = execute(lease, operation);
    active = result;
    return result;
  }
  async function dispose() {
    closed = true;
    phase = "dispose";
    if (active) {
      try {
        await ports.wait(active, end);
      } catch {
        firstFailure ??= { code: "cleanup_incomplete", phase };
      }
    }
    for (const record of ownership.records)
      if (!record.closed) {
        try {
          record.child.stdin.end();
        } catch {
          firstFailure ??= { code: "cleanup_incomplete", phase };
        }
      }
    try {
      await ports.wait(Promise.all(ownership.records.map((record) => record.done)), end);
    } catch {
      firstFailure ??= { code: "cleanup_incomplete", phase };
    }
    const cleanupIncomplete =
      ownership.attempts.filter((attempt) => attempt.originalReturned).length !==
        ownership.records.length ||
      ownership.failures.some((failure) => failure.stage === "spawn-call") ||
      (ownership.records.length > 0 && ports.now() >= end) ||
      ownership.records.some(
        (record) =>
          !record.closed ||
          !record.captured ||
          !streams.get(record)?.stdoutEnded ||
          !streams.get(record)?.stderrEnded,
      );
    if (cleanupIncomplete) firstFailure ??= { code: "cleanup_incomplete", phase };
    return { cleaned: !cleanupIncomplete, cleanupIncomplete };
  }
  function receipt() {
    return {
      closed,
      busy,
      phase,
      firstFailure,
      attempts: ownership.attempts,
      resources: ownership.records.map((record) => ({
        kind: record.kind,
        pid: record.child.pid ?? null,
        captured: record.captured,
        closed: record.closed,
        exited: record.exited,
        failed: record.failed,
        code: record.code,
        signal: record.signal,
        stdoutBytes: streams.get(record)?.stdoutBytes ?? 0,
        stderrBytes: streams.get(record)?.stderrBytes ?? 0,
        stdoutEnded: streams.get(record)?.stdoutEnded ?? false,
        stderrEnded: streams.get(record)?.stderrEnded ?? false,
      })),
      hashes: { identity: resources.identity.sha256, group: resources.group.sha256 },
    };
  }
  return {
    identity: (/** @type {object} */ lease) => operate(lease, "identity"),
    exactGroup: (/** @type {object} */ lease) => operate(lease, "exactGroup"),
    emptyGroup: (/** @type {object} */ lease) => operate(lease, "emptyGroup"),
    dispose,
    receipt,
  };
}
