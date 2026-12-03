import assert from "node:assert/strict";
import path from "node:path";
import { canonicalEntitlements } from "./entitlements.mjs";
/** @typedef {'parent'|'child'} Lane */
/** @typedef {'initial'|'pre'|'post'} Phase */
/** @typedef {'app'|'helper'|'framework'|'identity'|'group'} Role */
/** @typedef {'verify'|'identity'|'entitlements'} Operation */
/** @typedef {'admission'|'budget'|'spawn_unknown'|'bind'|'stdin'|'stream'|'output_limit'|'deadline'|'cancelled'|'exit'|'parse'|'requirement'|'identity'|'entitlements'|'join'} Failure */
/** @typedef {{on:(event:string,listener:(...args:unknown[])=>void)=>unknown}} ReadablePort */
/** @typedef {{once:(event:string,listener:(...args:unknown[])=>void)=>unknown,stdin:{end:()=>unknown,on:(event:string,listener:(...args:unknown[])=>void)=>unknown},stdout:ReadablePort,stderr:ReadablePort}} Original */
/** @typedef {{command:'/usr/bin/codesign',args:readonly string[],cwd:string,env:Readonly<Record<string,string>>,shell:false,detached:false,stdio:readonly ['pipe','pipe','pipe']}} SpawnSpec */
/** @typedef {{now:()=>number,wait:<T>(original:Promise<T>,end:number)=>Promise<T>,spawnOriginal:(spec:SpawnSpec)=>Original,aborted:()=>boolean}} Ports */
/** @typedef {{appRoot:string,resourcesRoot:string,helperPath:string,frameworkPath:string,nativeIdentityPath:string,nativeGroupPath:string,jobRoot:string}} Roots */
/** @typedef {{resourceDigest:string,bindingSha256:string,buildExpectationsSha256:string,jobId:string,nonce:string,owner:{installId:string,hostId:string,workspaceId:string}}} Proof */
/** @typedef {{appRoot:string,manifestSha256:string,helperPath:string,frameworkPath:string,nativePaths:string[],expectedTeamId:string,policy:'rea-native-minimal-v1',manifest:import('../rea-runtime/protocol.mjs').Manifest}} Request */
/** @typedef {{ordinal:number,phase:Phase,role:Role,operation:Operation,returnedOriginal:boolean,captured:boolean,exited:boolean,closed:boolean,code:number|null,signal:'SIGTERM'|'SIGKILL'|'other'|null,stdoutBytes:number,stderrBytes:number,stdoutEnded:boolean,stderrEnded:boolean,failure:Failure|null}} Attempt */
/** @typedef {{attempt:Attempt,original:Original,done:Promise<void>,streams:Promise<void>,out:Buffer[],err:Buffer[]}} OwnedToolRecord */
/** @typedef {{role:Role,target:string,cdhash:string|null,team:string,entitlements:string|null}} Target */
/** @param {unknown} value @returns {string} */
function string(value) {
  assert(
    typeof value === "string" &&
      value.length <= 2048 &&
      Array.from(value).every((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127),
  );
  return value;
}
/** @param {string} value */
function canonical(value) {
  assert(path.isAbsolute(value) && path.normalize(value) === value && value !== "/");
  return value;
}
/** @param {string} a @param {string} b */
function within(a, b) {
  return a === b || a.startsWith(b + "/");
}
/** @param {unknown} value @param {RegExp} pattern */
function match(value, pattern) {
  const s = string(value);
  assert(pattern.test(s));
  return s;
}
const HASH = /^[a-f0-9]{64}$/u,
  CDHASH = /^[a-f0-9]{40}$/u,
  TEAM = /^[A-Za-z0-9]{1,64}$/u;
/** Caller owns actual canonical/nonsymlink FS validation. This constructor performs no FS IO.
 * Ports are private construction, never caller RPC. Reuse one instance per lane/job.
 * @param {{roots:Roots,proof:Proof,productName:string,teamId:string,lane:Lane,originalEnd:number,ports:Ports}} input */
export function createSignatureAttestor(input) {
  const { ports } = input;
  const roots = Object.freeze({ ...input.roots });
  for (const value of Object.values(roots)) canonical(string(value));
  const product = match(input.productName, /^[A-Za-z0-9][A-Za-z0-9 -]{0,79}$/u),
    team = match(input.teamId, TEAM);
  assert(
    roots.appRoot.endsWith(".app") &&
      roots.resourcesRoot === path.join(roots.appRoot, "Contents/Resources"),
  );
  assert(
    roots.helperPath ===
      path.join(
        roots.appRoot,
        `Contents/Frameworks/${product} Helper.app/Contents/MacOS/${product} Helper`,
      ),
  );
  assert(
    roots.frameworkPath ===
      path.join(
        roots.appRoot,
        "Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework",
      ),
  );
  assert(
    roots.nativeIdentityPath === path.join(roots.resourcesRoot, "rea/native/darwin-arm64/observer"),
  );
  assert(
    roots.nativeGroupPath ===
      path.join(roots.resourcesRoot, "rea/native/darwin-arm64/group-observer"),
  );
  assert(!within(roots.appRoot, roots.jobRoot) && !within(roots.jobRoot, roots.appRoot));
  const proof = Object.freeze({ ...input.proof, owner: Object.freeze({ ...input.proof.owner }) });
  for (const key of ["resourceDigest", "bindingSha256", "buildExpectationsSha256"])
    match(Reflect.get(proof, key), HASH);
  for (const value of [proof.jobId, proof.nonce, ...Object.values(proof.owner)])
    assert(string(value).length > 0);
  const end = input.originalEnd,
    workEnd = end - 10000,
    lane = input.lane;
  assert(
    (lane === "parent" || lane === "child") &&
      Number.isSafeInteger(end) &&
      end > ports.now() &&
      end - ports.now() <= 90000 &&
      ports.now() < workEnd,
  );
  /** @type {Attempt[]} */ const attempts = [];
  /** @type {OwnedToolRecord[]} */ const records = [];
  /** @type {Phase[]} */ const phases = [];
  /** @type {Failure|null} */ let firstFailure = null;
  let active = false,
    uncertain = false;
  /** @param {Failure} code */
  const fail = (code) => {
    firstFailure ??= code;
  };
  /** @param {number} phaseEnd */
  const fence = (phaseEnd) => {
    if (ports.aborted()) {
      fail("cancelled");
      throw Error("refused");
    }
    if (ports.now() >= phaseEnd) {
      fail("deadline");
      throw Error("refused");
    }
    assert(!firstFailure);
  };
  /** @template T @param {Promise<T>} promise @param {number} phaseEnd */
  async function wait(promise, phaseEnd) {
    void promise.catch(() => undefined);
    fence(phaseEnd);
    const result = await ports.wait(promise, phaseEnd);
    fence(phaseEnd);
    return result;
  }
  /** Snapshot every consumed caller primitive synchronously before acquisition/await.
   * @param {Request} request @returns {{digest:string,targets:Target[]}} */
  function snapshot(request) {
    assert(
      request.appRoot === roots.appRoot &&
        request.helperPath === roots.helperPath &&
        request.frameworkPath === roots.frameworkPath &&
        request.expectedTeamId === team &&
        request.policy === "rea-native-minimal-v1",
    );
    assert(
      request.nativePaths.length === 2 &&
        request.nativePaths[0] === roots.nativeIdentityPath &&
        request.nativePaths[1] === roots.nativeGroupPath,
    );
    const digest = match(request.manifestSha256, HASH);
    assert(digest === proof.resourceDigest);
    const m = request.manifest;
    /** @param {Role} role @param {string} target @param {{cdhash:string,teamId:string,entitlementsSha256?:string}} row @returns {Target} */
    const identity = (role, target, row) => ({
      role,
      target,
      cdhash: match(row.cdhash, CDHASH),
      team: match(row.teamId, TEAM),
      entitlements: role === "framework" ? null : match(row.entitlementsSha256, HASH),
    });
    const helper = identity("helper", roots.helperPath, m.helper),
      framework = identity("framework", roots.frameworkPath, m.framework);
    assert(
      m.helper.relativePath ===
        path.relative(path.join(roots.appRoot, "Contents"), roots.helperPath),
    );
    assert(
      m.framework.relativePath ===
        "Frameworks/Electron Framework.framework/Versions/A/Electron Framework",
    );
    assert(
      m.native.length === 2 && m.native[0].role === "identity" && m.native[1].role === "group",
    );
    const native = m.native.map((row, index) => {
      assert(row.path === `native/darwin-arm64/${index === 0 ? "observer" : "group-observer"}`);
      return identity(
        index === 0 ? "identity" : "group",
        index === 0 ? roots.nativeIdentityPath : roots.nativeGroupPath,
        row,
      );
    });
    assert(
      m.signing.outerTeamId === team &&
        [helper, framework, ...native].every((row) => row.team === team),
    );
    /** @type {Target[]} */ const targets = [
      { role: "app", target: roots.appRoot, cdhash: null, team, entitlements: null },
      helper,
      framework,
      ...native,
    ];
    return { digest, targets: targets.map((row) => Object.freeze(row)) };
  }
  /** @param {Phase} phase @param {Target} target @param {Operation} operation @param {number} phaseEnd */
  async function execute(phase, target, operation, phaseEnd) {
    fence(phaseEnd);
    // Strict verification scales with the signed bundle; use the captured
    // phase budget rather than an arbitrary two-second per-tool deadline.
    const subEnd = phaseEnd;
    if (attempts.length >= 39) {
      fail("budget");
      throw Error("refused");
    }
    const requirement = `=anchor apple generic and certificate leaf[subject.OU] = "${team}"`;
    let args;
    if (operation === "verify")
      args = [
        "--verify",
        "--strict",
        "--verbose=0",
        "--test-requirement",
        requirement,
        target.target,
      ];
    else if (operation === "identity") args = ["--display", "--verbose=4", target.target];
    else args = ["--display", "--entitlements", "-", "--xml", target.target];
    /** @type {Attempt} */ const attempt = {
      ordinal: attempts.length + 1,
      phase,
      role: target.role,
      operation,
      returnedOriginal: false,
      captured: false,
      exited: false,
      closed: false,
      code: null,
      signal: null,
      stdoutBytes: 0,
      stderrBytes: 0,
      stdoutEnded: false,
      stderrEnded: false,
      failure: null,
    };
    attempts.push(attempt);
    /** @type {()=>void} */ let closeDone = () => {},
      streamDone = () => {};
    /** @type {Promise<void>} */ const done = new Promise((resolve) => {
      closeDone = () => resolve(undefined);
    });
    /** @type {Promise<void>} */ const streams = new Promise((resolve) => {
      streamDone = () => resolve(undefined);
    });
    /** @type {Original} */ let child;
    fence(subEnd);
    try {
      child = ports.spawnOriginal(
        Object.freeze({
          command: "/usr/bin/codesign",
          args: Object.freeze(args),
          cwd: roots.jobRoot,
          env: Object.freeze({
            PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
            HOME: roots.jobRoot + "/home",
            TMPDIR: roots.jobRoot + "/tmp",
            LANG: "en_US.UTF-8",
            TZ: "UTC",
          }),
          shell: false,
          detached: false,
          stdio: Object.freeze(/** @type {const} */ (["pipe", "pipe", "pipe"])),
        }),
      );
    } catch {
      attempt.failure = "spawn_unknown";
      uncertain = true;
      fail("spawn_unknown");
      throw Error("refused");
    }
    attempt.returnedOriginal = true;
    /** @type {OwnedToolRecord} */ const record = {
      attempt,
      original: child,
      done,
      streams,
      out: [],
      err: [],
    };
    records.push(record);
    /** @param {Failure} code */ const broken = (code) => {
      attempt.failure ??= code;
      fail(code);
    };
    try {
      child.once("error", () => broken("stream"));
      child.once("exit", () => {
        attempt.exited = true;
      });
      child.once("close", (code, signal) => {
        attempt.closed = true;
        attempt.code =
          typeof code === "number" && Number.isSafeInteger(code) && code >= 0 && code <= 255
            ? code
            : null;
        if (signal === null) attempt.signal = null;
        else if (signal === "SIGTERM" || signal === "SIGKILL") attempt.signal = signal;
        else attempt.signal = "other";
        if (attempt.code === null || attempt.signal !== null || attempt.code !== 0)
          broken(operation === "verify" ? "requirement" : "exit");
        closeDone();
      });
      attempt.captured = true;
      child.stdin.on("error", () => broken("stdin"));
      for (const [stream, name] of /** @type {[ReadablePort,'stdout'|'stderr'][]} */ ([
        [child.stdout, "stdout"],
        [child.stderr, "stderr"],
      ])) {
        stream.on("data", (chunk) => {
          if (!Buffer.isBuffer(chunk)) {
            broken("stream");
            return;
          }
          const key = name === "stdout" ? "stdoutBytes" : "stderrBytes";
          const total = attempt[key] + chunk.length;
          attempt[key] = Math.min(65536, total);
          if (total > 65536) {
            broken("output_limit");
            return;
          }
          (name === "stdout" ? record.out : record.err).push(Buffer.from(chunk));
        });
        stream.on("end", () => {
          if (name === "stdout") attempt.stdoutEnded = true;
          else attempt.stderrEnded = true;
          if (attempt.stdoutEnded && attempt.stderrEnded) streamDone();
        });
        stream.on("error", () => broken("stream"));
      }
      child.stdin.end();
    } catch {
      broken("bind");
      uncertain = true;
      try {
        child.stdin.end();
      } catch {
        broken("stdin");
      }
    }
    try {
      await wait(Promise.all([done, streams]), subEnd);
    } catch {
      if (!firstFailure) fail(ports.now() >= subEnd ? "deadline" : "join");
      attempt.failure ??= firstFailure;
      throw Error("refused");
    }
    assert(
      attempt.closed &&
        attempt.exited &&
        attempt.code === 0 &&
        attempt.signal === null &&
        !attempt.failure,
    );
    return { out: Buffer.concat(record.out), err: Buffer.concat(record.err) };
  }
  /** @param {Phase} phase @param {Target} target @param {number} phaseEnd */
  async function checkTarget(phase, target, phaseEnd) {
    await execute(phase, target, "verify", phaseEnd);
    const display = await execute(phase, target, "identity", phaseEnd);
    let raw;
    try {
      raw = new TextDecoder("utf-8", { fatal: true }).decode(display.err);
    } catch {
      fail("parse");
      throw Error("refused");
    }
    const lines = raw.split(/\r?\n/u);
    const teams = lines.filter((s) => s.startsWith("TeamIdentifier="));
    assert(teams.length === 1 && teams[0] === `TeamIdentifier=${target.team}`);
    if (target.cdhash !== null) {
      const hashes = lines.filter((s) => s.startsWith("CDHash="));
      assert(hashes.length === 1 && hashes[0] === `CDHash=${target.cdhash}`);
    }
    if (target.entitlements !== null) {
      const value = await execute(phase, target, "entitlements", phaseEnd);
      try {
        assert(canonicalEntitlements(value.out).sha256 === target.entitlements);
      } catch {
        fail("entitlements");
        throw Error("refused");
      }
    }
  }
  /** @param {Request} request */
  async function verifySignatures(request) {
    if (active || firstFailure) {
      fail("admission");
      return /** @type {const} */ ({ verified: false, reason: "unavailable" });
    }
    active = true;
    /** @type {{digest:string,targets:Target[]}} */ let facts;
    try {
      facts = snapshot(request);
    } catch {
      fail("admission");
      active = false;
      return /** @type {const} */ ({ verified: false, reason: "invalid" });
    }
    const phase = /** @type {Phase|undefined} */ (["initial", "pre", "post"][phases.length]);
    if (!phase) {
      fail("budget");
      active = false;
      return /** @type {const} */ ({ verified: false, reason: "unavailable" });
    }
    const selectedPhase = phase;
    phases.push(selectedPhase);
    const phaseEnd = selectedPhase === "post" ? end : workEnd;
    try {
      let nextTarget = 0;
      async function worker() {
        while (nextTarget < facts.targets.length) {
          try {
            fence(phaseEnd);
            const target = facts.targets[nextTarget++];
            await checkTarget(selectedPhase, target, phaseEnd);
          } catch {
            if (!firstFailure) fail("identity");
            throw Error("refused");
          }
        }
      }
      const outcomes = await Promise.allSettled([worker(), worker()]);
      if (outcomes.some((outcome) => outcome.status === "rejected")) throw Error("refused");
      fence(phaseEnd);
    } catch {
      if (!firstFailure) fail("identity");
    }
    // Cleanup does not use the sticky operational fence or work cancellation.
    // It joins the same retained originals under the captured hard end.
    try {
      const drained = await join(end);
      if (!drained.joined) fail("join");
      if (!firstFailure) fence(phaseEnd);
      if (!firstFailure)
        return /** @type {const} */ ({
          verified: true,
          manifestSha256: facts.digest,
          teamId: team,
        });
      return /** @type {const} */ ({
        verified: false,
        reason:
          firstFailure === "identity" ||
          firstFailure === "parse" ||
          firstFailure === "entitlements" ||
          firstFailure === "requirement"
            ? "invalid"
            : "unavailable",
      });
    } catch {
      if (!firstFailure) fail("join");
      uncertain = true;
      return /** @type {const} */ ({ verified: false, reason: "unavailable" });
    } finally {
      active = false;
    }
  }

  /** Join still observes originals after sticky operational failure/cancel. @param {number} requestedEnd */
  async function join(requestedEnd) {
    assert(Number.isSafeInteger(requestedEnd));
    const joinEnd = Math.min(end, requestedEnd);
    assert(Number.isSafeInteger(joinEnd));
    for (const record of records) {
      try {
        const promise = Promise.all([record.done, record.streams]);
        void promise.catch(() => undefined);
        assert(ports.now() < joinEnd);
        await ports.wait(promise, joinEnd);
        assert(ports.now() < joinEnd);
      } catch {
        uncertain = true;
        fail("join");
      }
    }
    const pendingOriginals = records.filter(
        (r) => !r.attempt.captured || !r.attempt.closed || !r.attempt.exited,
      ).length,
      pendingStreams = records.filter(
        (r) => !r.attempt.stdoutEnded || !r.attempt.stderrEnded,
      ).length;
    if (
      pendingOriginals ||
      pendingStreams ||
      attempts.filter((row) => row.returnedOriginal).length !== records.length
    )
      uncertain = true;
    return Object.freeze({
      joined: !uncertain && pendingOriginals === 0 && pendingStreams === 0,
      uncertain,
      pendingOriginals,
      pendingStreams,
      failure: firstFailure,
    });
  }
  return Object.freeze({
    verifySignatures,
    join,
    receipt: () =>
      Object.freeze({
        schemaVersion: 1,
        policy: "parent39-child39-v1",
        bindingVersion: "runtime-binding-v1",
        lane,
        originalEnd: end,
        ...proof,
        spent: attempts.length,
        phases: Object.freeze([...phases]),
        attempts: Object.freeze(attempts.map((row) => Object.freeze({ ...row }))),
        incomplete:
          uncertain ||
          attempts.filter((row) => row.returnedOriginal).length !== records.length ||
          records.some(
            (r) =>
              !r.attempt.captured ||
              !r.attempt.exited ||
              !r.attempt.closed ||
              !r.attempt.stdoutEnded ||
              !r.attempt.stderrEnded,
          ),
        failure: firstFailure,
      }),
  });
}
