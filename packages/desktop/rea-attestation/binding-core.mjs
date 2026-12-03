import assert from "node:assert/strict";
import path from "node:path";
import { createHash } from "node:crypto";
import { encodeExpectations, parseExpectations } from "./expectations.mjs";
/** @typedef {import('../rea-runtime/runtime-binding.mjs').RuntimeAdmission} Admission */
/** @typedef {import('../rea-runtime/runtime-binding.mjs').RuntimeSession} Session */
/** @typedef {import('../rea-runtime/runtime-binding.mjs').RuntimeJoinResult} JoinResult */
/** @typedef {import('../rea-runtime/runtime-binding.mjs').PrivateBindingReceipt} Receipt */
/** @typedef {import('../rea-runtime/runtime-binding.mjs').TrustInput} TrustInput */
/** @typedef {{now:()=>number,wait:<T>(original:Promise<T>,end:number)=>Promise<T>,cancelled:()=>boolean,spawnOriginal:import('./signatures.mjs').Ports['spawnOriginal'],track:<T>(original:Promise<T>)=>Promise<T>,readStable:(file:string,cap:number)=>Promise<Buffer>,canonical:(file:string,directory?:boolean)=>Promise<void>,build:unknown,proof:{bindingSha256:string,buildExpectationsSha256:string}}} ConstructionPorts */
/** @typedef {{resolvePackagedReaRuntime:typeof import('../src/daemon/rea-runtime.js').resolvePackagedReaRuntime,describeRuntime:typeof import('../src/daemon/rea-runtime.js').describeRuntime,createSignatureAttestor:typeof import('./signatures.mjs').createSignatureAttestor}} Dependencies */
/** @param {Uint8Array} bytes */
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
/** @param {string} value */
function canonicalPath(value) {
  assert(
    path.isAbsolute(value) &&
      path.normalize(value) === value &&
      value !== "/" &&
      !Array.from(value).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127),
  );
  return value;
}
/** Trusted private composition only. The installed wrapper supplies real 2A/Stage A imports.
 * Parent-verified sealed app is bootstrap trust; stable same-UID hashes do not authenticate an install.
 * 2A owns its internal FDs: unavailable is always uncertain, never a failed-FD clean proof.
 * @param {Admission} input @param {ConstructionPorts} inputPorts @param {Dependencies} inputDeps @param {'child'|'parent'} [lane] @returns {Promise<Session>} */
export async function createBindingSession(input, inputPorts, inputDeps, lane = "child") {
  assert(lane === "child" || lane === "parent", "binding-lane");
  const a = Object.freeze({ ...input, owner: Object.freeze({ ...input.owner }) });
  const ports = Object.freeze({
    ...inputPorts,
    proof: Object.freeze({
      bindingSha256: inputPorts.proof.bindingSha256,
      buildExpectationsSha256: inputPorts.proof.buildExpectationsSha256,
    }),
  });
  const suppliedBuildBytes = encodeExpectations(inputPorts.build);
  const deps = Object.freeze({ ...inputDeps });
  const originalEnd = a.originalEnd,
    workEnd = a.workEnd;
  assert(
    a.schemaVersion === 1 &&
      Number.isSafeInteger(originalEnd) &&
      workEnd === originalEnd - 10000 &&
      originalEnd - ports.now() <= 90000,
  );
  for (const value of [
    a.resourceDigest,
    ports.proof.bindingSha256,
    ports.proof.buildExpectationsSha256,
  ])
    assert(/^[a-f0-9]{64}$/u.test(value));
  canonicalPath(a.resourcesPath);
  canonicalPath(a.nodeExecPath);
  canonicalPath(a.jobRoot);
  const contents = path.dirname(a.resourcesPath),
    appRoot = path.dirname(contents);
  assert(
    path.basename(a.resourcesPath) === "Resources" &&
      path.basename(contents) === "Contents" &&
      appRoot.endsWith(".app"),
  );
  assert(
    a.jobRoot !== appRoot &&
      !a.jobRoot.startsWith(appRoot + "/") &&
      !appRoot.startsWith(a.jobRoot + "/"),
  );
  assert(a.platform === "darwin" && a.arch === "arm64");
  /** All originals remain retained even after a bounded view times out. @type {{original:Promise<unknown>,settled:boolean}[]} */
  const transactions = [];
  let uncertain = false,
    failed = false,
    diagnosticFailed = false,
    active = false,
    phase = -1;
  /** @type {ReturnType<Dependencies['createSignatureAttestor']>|null} */ let attestor = null;
  /** @typedef {{original:Promise<JoinResult>,toolOriginal:Promise<Awaited<ReturnType<ReturnType<Dependencies['createSignatureAttestor']>['join']>>>|null,toolSettled:boolean,settled:boolean,joined:boolean,end:number}} Drain */
  /** @type {Drain[]} */ const drains = [];
  /** @type {Drain|null} */ let currentDrain = null;
  /** @template T @param {()=>Promise<T>} call */
  function retain(call) {
    /** @type {Promise<T>} */ let original;
    try {
      original = call();
      assert(original && typeof original.then === "function");
    } catch {
      uncertain = true;
      failed = true;
      throw Error("runtime-binding-unavailable");
    }
    const record = { original: /** @type {Promise<unknown>} */ (original), settled: false };
    transactions.push(record);
    void original.then(
      () => {
        record.settled = true;
        return undefined;
      },
      () => {
        record.settled = true;
        uncertain = true;
        failed = true;
      },
    );
    try {
      ports.track(original);
    } catch {
      uncertain = true;
      failed = true;
      throw Error("runtime-binding-unavailable");
    }
    return original;
  }
  /** @param {number} end @param {boolean} work */
  function fence(end, work) {
    assert(ports.now() < end && (!work || !ports.cancelled()), "runtime-binding-unavailable");
  }
  /** @template T @param {()=>Promise<T>} call */
  async function construct(call) {
    fence(workEnd, true);
    const original = retain(call);
    const value = await ports.wait(original, workEnd);
    fence(workEnd, true);
    return value;
  }
  const expectationsPath = path.join(
    a.resourcesPath,
    "rea/runtime-binding-v1/build-expectations.json",
  );
  const bytes = await construct(() => ports.readStable(expectationsPath, 65536));
  assert(sha(bytes) === ports.proof.buildExpectationsSha256);
  const build = parseExpectations(bytes);
  assert(suppliedBuildBytes.equals(bytes));
  const roots = Object.freeze({
    appRoot,
    resourcesRoot: a.resourcesPath,
    helperPath: path.join(
      appRoot,
      `Contents/Frameworks/${build.productName} Helper.app/Contents/MacOS/${build.productName} Helper`,
    ),
    frameworkPath: path.join(
      appRoot,
      "Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework",
    ),
    nativeIdentityPath: path.join(a.resourcesPath, "rea/native/darwin-arm64/observer"),
    nativeGroupPath: path.join(a.resourcesPath, "rea/native/darwin-arm64/group-observer"),
    jobRoot: a.jobRoot,
  });
  assert(a.nodeExecPath === roots.helperPath);
  for (const key of ["appRoot", "resourcesRoot", "jobRoot"])
    await construct(() => ports.canonical(Reflect.get(roots, key), true));
  for (const file of [
    roots.helperPath,
    roots.frameworkPath,
    roots.nativeIdentityPath,
    roots.nativeGroupPath,
  ])
    await construct(() => ports.canonical(file));
  fence(workEnd, true);
  const proof = Object.freeze({
    resourceDigest: a.resourceDigest,
    ...ports.proof,
    jobId: a.jobId,
    nonce: a.nonce,
    owner: a.owner,
  });
  attestor = deps.createSignatureAttestor({
    roots,
    proof,
    productName: build.productName,
    teamId: build.teamId,
    lane,
    originalEnd,
    ports: {
      now: ports.now,
      wait: ports.wait,
      spawnOriginal: ports.spawnOriginal,
      aborted: () => phase < 0 || ports.now() >= originalEnd || (phase < 2 && ports.cancelled()),
    },
  });
  const runtimeExpectations = Object.freeze({
    productName: build.productName,
    teamId: build.teamId,
    upstream: build.upstream,
    patches: build.patches,
    runnerSourceInventorySha256: build.runnerSourceInventorySha256,
    native: build.native,
  });
  const tools = attestor;
  /** @returns {Receipt} */
  function receipt() {
    /** @type {Receipt['attestation']} */ let ledger = null;
    try {
      ledger = tools.receipt();
    } catch {
      diagnosticFailed = true;
    }
    return Object.freeze({
      schemaVersion: 1,
      bindingVersion: "runtime-binding-v1",
      profileVersion: "owned-static-attestation-v2",
      ...proof,
      originalEnd,
      attestation: ledger,
      diagnosticFailed,
      incomplete:
        uncertain ||
        diagnosticFailed ||
        active ||
        transactions.some((r) => !r.settled) ||
        drains.some((r) => !r.settled) ||
        ledger === null ||
        ledger.incomplete,
    });
  }
  /** Nonterminal generation drain. Do not track this promise into its own pending IO set.
   * @param {number} requestedEnd */
  function join(requestedEnd) {
    assert(Number.isSafeInteger(requestedEnd));
    const record = currentDrain ?? startDrain(requestedEnd);
    // A view can tighten, never renew, the first original drain's captured end.
    const end = Math.min(originalEnd, record.end, requestedEnd);
    return viewDrain(record, end);
  }
  /** @param {Drain} record @param {number} end @returns {Promise<JoinResult>} */
  async function viewDrain(record, end) {
    try {
      fence(end, false);
      const result = await ports.wait(record.original, end);
      fence(end, false);
      if (!uncertain && !diagnosticFailed) return result;
    } catch {
      uncertain = true;
      failed = true;
    }
    const pending =
      transactions.filter((r) => !r.settled).length +
      drains.filter((r) => r.toolOriginal && !r.toolSettled).length;
    return Object.freeze({
      joined: false,
      uncertain: true,
      pendingIO: pending || (!record.settled ? 1 : 0),
      attestation: receipt().attestation,
    });
  }
  /** @param {number} requestedEnd */
  function startDrain(requestedEnd) {
    assert(Number.isSafeInteger(requestedEnd));
    const end = Math.min(originalEnd, requestedEnd);
    /** @type {Drain} */ const record = {
      original: Promise.resolve(
        /** @type {JoinResult} */ ({
          joined: false,
          uncertain: true,
          pendingIO: 1,
          attestation: null,
        }),
      ),
      end,
      toolOriginal: null,
      toolSettled: false,
      settled: false,
      joined: false,
    };
    // The async body yields before any external port, so registration precedes acquisition.
    record.original = Promise.resolve().then(async () => {
      for (const item of transactions) {
        if (item.settled) continue;
        try {
          fence(end, false);
          await ports.wait(item.original, end);
          fence(end, false);
        } catch {
          uncertain = true;
          failed = true;
        }
      }
      try {
        fence(end, false);
        const original = tools.join(end);
        record.toolOriginal = original;
        void original.then(
          () => {
            record.toolSettled = true;
            return undefined;
          },
          () => {
            record.toolSettled = true;
            uncertain = true;
          },
        );
        const result = await ports.wait(original, end);
        fence(end, false);
        if (
          !result.joined ||
          result.uncertain ||
          result.pendingOriginals !== 0 ||
          result.pendingStreams !== 0
        )
          uncertain = true;
      } catch {
        uncertain = true;
        failed = true;
      }
      const pendingIO =
        transactions.filter((r) => !r.settled).length +
        drains.filter((r) => r.toolOriginal && !r.toolSettled).length;
      const ledger = receipt().attestation;
      const joined =
        !uncertain &&
        !diagnosticFailed &&
        pendingIO === 0 &&
        ledger !== null &&
        !ledger.incomplete &&
        ports.now() < end;
      record.joined = joined;
      return Object.freeze({
        joined,
        uncertain: uncertain || !joined,
        pendingIO,
        attestation: ledger,
      });
    });
    drains.push(record);
    currentDrain = record;
    void record.original.then(
      () => {
        record.settled = true;
        return undefined;
      },
      () => {
        record.settled = true;
        uncertain = true;
        failed = true;
      },
    );
    return record;
  }
  return Object.freeze({
    resolve: async (/** @type {TrustInput} */ trust) => {
      const previous = currentDrain;
      if (
        failed ||
        uncertain ||
        active ||
        phase >= 2 ||
        (previous && (!previous.settled || !previous.joined))
      ) {
        failed = true;
        throw Error("runtime-binding-unavailable");
      }
      if (
        trust.resourcesPath !== a.resourcesPath ||
        trust.nodeExecPath !== a.nodeExecPath ||
        trust.platform !== a.platform ||
        trust.arch !== a.arch
      ) {
        failed = true;
        throw Error("runtime-binding-unavailable");
      }
      // Preserve every old original; only the current-generation lookup advances.
      if (previous) currentDrain = null;
      active = true;
      phase++;
      const work = phase < 2,
        end = work ? workEnd : originalEnd;
      try {
        fence(end, work);
        const original = retain(() =>
          deps.resolvePackagedReaRuntime(
            Object.freeze({
              resourcesPath: a.resourcesPath,
              nodeExecPath: a.nodeExecPath,
              platform: a.platform,
              arch: a.arch,
            }),
            runtimeExpectations,
            {
              verifySignatures: async (request) => {
                try {
                  assert(
                    request.appRoot === roots.appRoot &&
                      request.manifestSha256 === a.resourceDigest &&
                      request.helperPath === roots.helperPath &&
                      request.frameworkPath === roots.frameworkPath &&
                      request.nativePaths.length === 2 &&
                      request.nativePaths[0] === roots.nativeIdentityPath &&
                      request.nativePaths[1] === roots.nativeGroupPath &&
                      request.expectedTeamId === build.teamId &&
                      request.policy === "rea-native-minimal-v1",
                  );
                  fence(end, work);
                  return await tools.verifySignatures(request);
                } catch {
                  failed = true;
                  return { verified: false, reason: "unavailable" };
                }
              },
            },
          ),
        );
        // Even after the work view times out, a late unavailable cannot hide a failed FD close.
        void original.then(
          (result) => {
            if (result.state !== "configured") uncertain = true;
            return undefined;
          },
          () => {
            uncertain = true;
          },
        );
        const result = await ports.wait(original, end);
        fence(end, work);
        assert(!failed && !uncertain);
        if (result.state !== "configured") {
          uncertain = true;
          throw Error("runtime-binding-unavailable");
        }
        const description = deps.describeRuntime(result.runtime);
        assert(
          description.version === "6.5.0" &&
            description.adapterVersion === "owned-static-v1" &&
            description.resourceDigest === a.resourceDigest,
        );
        return Object.freeze({
          version: description.version,
          adapterVersion: description.adapterVersion,
          resourceDigest: description.resourceDigest,
        });
      } catch {
        failed = true;
        throw Error("runtime-binding-unavailable");
      } finally {
        active = false;
      }
    },
    join,
    receipt,
  });
}
