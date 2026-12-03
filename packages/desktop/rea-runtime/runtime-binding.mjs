import assert from "node:assert/strict";
import path from "node:path";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
/** @typedef {{schemaVersion:1,jobRoot:string,descriptorSha256:string,jobId:string,nonce:string,owner:Readonly<{installId:string,hostId:string,workspaceId:string}>,resourceDigest:string,originalEnd:number,workEnd:number,uid:number,resourcesPath:string,nodeExecPath:string,platform:string,arch:string}} RuntimeAdmission */
/** @typedef {{resourcesPath:string,nodeExecPath:string,platform:string,arch:string}} TrustInput */
/** @typedef {{resourceDigest:string,version:'6.5.0',adapterVersion:'owned-static-v1'}} TrustedDescription */
/** @typedef {ReturnType<ReturnType<typeof import('../rea-attestation/signatures.mjs').createSignatureAttestor>['receipt']>} AttestationLedger */
/** @typedef {{schemaVersion:1,bindingVersion:'runtime-binding-v1',profileVersion:'owned-static-attestation-v2',resourceDigest:string,bindingSha256:string,buildExpectationsSha256:string,jobId:string,nonce:string,owner:RuntimeAdmission['owner'],originalEnd:number,attestation:AttestationLedger|null,diagnosticFailed:boolean,incomplete:boolean}} PrivateBindingReceipt */
/** @typedef {{joined:boolean,uncertain:boolean,pendingIO:number,attestation:AttestationLedger|null}} RuntimeJoinResult */
/** @typedef {{resolve:(input:TrustInput)=>Promise<TrustedDescription>,join:(end:number)=>Promise<RuntimeJoinResult>,receipt:()=>PrivateBindingReceipt|null}} RuntimeSession */
/** @typedef {{create:(input:RuntimeAdmission)=>Promise<RuntimeSession>,join:(end:number)=>Promise<RuntimeJoinResult>,receipt:()=>PrivateBindingReceipt|null}} RuntimeFactory */
/** @typedef {{now:()=>number,wait:<T>(promise:Promise<T>,end:number)=>Promise<T>,cancelled:()=>boolean,spawnOriginal:(spec:import('../rea-attestation/signatures.mjs').SpawnSpec)=>import('../rea-attestation/signatures.mjs').Original}} ClockPorts */
/** @typedef {{readStable:(file:string,cap:number)=>Promise<Buffer>,canonical:(file:string,directory?:boolean)=>Promise<void>,importModule:(url:string)=>Promise<unknown>}} LoaderIO */
/** @param {Uint8Array} bytes */ const sha = (bytes) =>
  createHash("sha256").update(bytes).digest("hex");
/** @param {string} file @param {boolean} [directory] */
async function canonical(file, directory = false) {
  assert(path.isAbsolute(file) && path.normalize(file) === file && file !== "/");
  let current = path.parse(file).root;
  const parts = file.slice(current.length).split(path.sep);
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    const s = await lstat(current);
    assert(
      !s.isSymbolicLink() && (index < parts.length - 1 || directory ? s.isDirectory() : s.isFile()),
    );
  }
  assert((await realpath(file)) === file);
}
/** @param {import('node:fs').Stats} a @param {import('node:fs').Stats} b */
function same(a, b) {
  return ["dev", "ino", "size", "mode", "uid", "nlink", "mtimeMs", "ctimeMs"].every(
    (k) => Reflect.get(a, k) === Reflect.get(b, k),
  );
}
/** A transaction owns its FD until normal close; failure to close is uncertain.
 * @param {string} file @param {number} cap @param {Set<import('node:fs/promises').FileHandle>} owned */
async function readStable(file, cap, owned) {
  await canonical(file);
  const before = await lstat(file);
  assert(before.isFile() && before.size <= cap);
  const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  owned.add(fd);
  let result = Buffer.alloc(0),
    invalid = false;
  try {
    const opened = await fd.stat();
    assert(same(before, opened));
    const bytes = Buffer.alloc(opened.size + 1);
    let count = 0;
    while (count < bytes.length) {
      const r = await fd.read(bytes, count, bytes.length - count, null);
      if (!r.bytesRead) break;
      count += r.bytesRead;
    }
    assert(
      count === opened.size && same(opened, await fd.stat()) && same(opened, await lstat(file)),
    );
    result = bytes.subarray(0, count);
  } catch {
    invalid = true;
  }
  // There is no early return: even a failed read transaction closes its FD.
  try {
    await fd.close();
    owned.delete(fd);
  } catch {
    throw Error("binding-io-uncertain");
  }
  assert(!invalid, "binding-io-invalid");
  return result;
}
/** @param {unknown} value @returns {Record<string,unknown>} */
function object(value) {
  assert(value !== null && typeof value === "object" && !Array.isArray(value));
  return /** @type {Record<string,unknown>} */ (value);
}
/** @param {unknown} value */
function freeze(value) {
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) freeze(item);
    Object.freeze(value);
  }
}
/** @param {RuntimeAdmission} a @param {number} now */
function admissionPaths(a, now) {
  assert(
    a.schemaVersion === 1 &&
      Number.isSafeInteger(a.originalEnd) &&
      a.workEnd === a.originalEnd - 10000 &&
      a.originalEnd - now <= 90000,
  );
  assert(now < a.workEnd);
  for (const value of [a.jobRoot, a.resourcesPath, a.nodeExecPath])
    assert(
      path.isAbsolute(value) &&
        path.normalize(value) === value &&
        value !== "/" &&
        !Array.from(value).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127),
    );
  for (const value of [a.descriptorSha256, a.resourceDigest]) assert(/^[a-f0-9]{64}$/u.test(value));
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
  const rea = path.join(a.resourcesPath, "rea"),
    bindingRoot = path.join(rea, "runtime-binding-v1"),
    binding = path.join(bindingRoot, "binding.mjs"),
    expectations = path.join(bindingRoot, "build-expectations.json");

  return { rea, bindingRoot, binding, expectations };
}
/** Fixed binding bootstrap trusts parent-verified sealed install code, not an
 * unsigned manifest's self-assertion. Stable file/hash checks do not authenticate
 * a mutable same-UID filesystem. Independent child 2A follows import.
 * No IO happens until create receives the context-validated admission.
 * @param {ClockPorts} clocks @param {LoaderIO} [injectedIO] @returns {RuntimeFactory} */
export function createRuntimeFactory(clocks, injectedIO) {
  /** Failed FD closes retain the actual original, not just a clean-looking flag.
   * @type {Set<import('node:fs/promises').FileHandle>} */ const ownedFDs = new Set();
  const io = injectedIO ?? {
    readStable: (/** @type {string} */ file, /** @type {number} */ cap) =>
      readStable(file, cap, ownedFDs),
    canonical,
    importModule: async (/** @type {string} */ url) => import(url),
  };
  /** @type {Set<Promise<unknown>>} */ const pending = new Set();
  /** @type {RuntimeSession|null} */ let session = null;
  /** @type {RuntimeAdmission|null} */ let admission = null;
  let uncertain = false,
    failed = false,
    started = false,
    diagnosticFailed = false;
  /** @typedef {{original:Promise<RuntimeJoinResult>|null,settled:boolean,joined:boolean}} DrainEpoch */
  /** @returns {DrainEpoch} */ const newEpoch = () => ({
    original: null,
    settled: false,
    joined: false,
  });
  /** Every original remains retained; at most three admitted resolve epochs. */
  const epochs = [newEpoch()];
  let activeDrains = 0;
  /** @type {Omit<PrivateBindingReceipt,'attestation'|'diagnosticFailed'|'incomplete'>|null} */ let proof =
    null;
  /** @template T @param {Promise<T>} promise */
  function track(promise) {
    pending.add(promise);
    void promise.then(
      () => pending.delete(promise),
      (error) => {
        if (error instanceof Error && error.message === "binding-io-uncertain") uncertain = true;
        pending.delete(promise);
      },
    );
    return promise;
  }
  /** @param {number} end */
  function workFence(end) {
    assert(!clocks.cancelled() && clocks.now() < end, "runtime-binding-unavailable");
  }
  /** @template T @param {()=>Promise<T>} call @param {number} end */
  async function work(call, end) {
    workFence(end);
    /** @type {Promise<T>} */ let original;
    try {
      original = track(call());
    } catch {
      uncertain = true;
      throw Error("runtime-binding-unavailable");
    }
    const value = await clocks.wait(original, end);
    workFence(end);
    return value;
  }
  /** @param {RuntimeAdmission} input */
  async function create(input) {
    assert(!started, "runtime-binding-unavailable");
    started = true;
    admission = Object.freeze({ ...input, owner: Object.freeze({ ...input.owner }) });
    const a = admission;
    try {
      workFence(a.workEnd);
      const { rea, bindingRoot, binding, expectations } = admissionPaths(a, clocks.now());
      await work(() => io.canonical(bindingRoot, true), a.workEnd);
      const manifestBytes = await work(
        () => io.readStable(path.join(rea, "runtime-manifest.json"), 8388608),
        a.workEnd,
      );
      assert(sha(manifestBytes) === a.resourceDigest);
      const manifest = object(
        JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes)),
      );
      assert(Array.isArray(manifest.inventory) && manifest.inventory.length <= 20000);
      const bindingBytes = await work(() => io.readStable(binding, 8388608), a.workEnd),
        expectationBytes = await work(() => io.readStable(expectations, 65536), a.workEnd);
      for (const [name, bytes] of /** @type {[string,Buffer][]} */ ([
        ["runtime-binding-v1/binding.mjs", bindingBytes],
        ["runtime-binding-v1/build-expectations.json", expectationBytes],
      ])) {
        const rows = manifest.inventory.map(object).filter((row) => row.path === name);
        assert(
          rows.length === 1 && rows[0].bytes === bytes.length && rows[0].sha256 === sha(bytes),
        );
      }
      const build = object(
        JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(expectationBytes)),
      );
      assert(
        build.schemaVersion === 1 &&
          build.bindingVersion === "runtime-binding-v1" &&
          build.profileVersion === "owned-static-attestation-v2" &&
          build.budgetPolicy === "parent39-child39-v1",
      );
      freeze(build);
      proof = Object.freeze({
        schemaVersion: 1,
        bindingVersion: "runtime-binding-v1",
        profileVersion: "owned-static-attestation-v2",
        resourceDigest: a.resourceDigest,
        bindingSha256: sha(bindingBytes),
        buildExpectationsSha256: sha(expectationBytes),
        jobId: a.jobId,
        nonce: a.nonce,
        owner: a.owner,
        originalEnd: a.originalEnd,
      });
      const namespace = object(
        await work(() => io.importModule(pathToFileURL(binding).href), a.workEnd),
      );
      assert(
        Object.keys(namespace).sort().join(",") ===
          "bindingVersion,createParentSession,createSession" &&
          namespace.bindingVersion === "runtime-binding-v1" &&
          typeof namespace.createSession === "function" &&
          typeof namespace.createParentSession === "function",
      );
      /** @type {Promise<unknown>} */ let construction;
      try {
        construction = Promise.resolve(
          Reflect.apply(namespace.createSession, undefined, [
            a,
            Object.freeze({
              now: clocks.now,
              wait: clocks.wait,
              cancelled: clocks.cancelled,
              spawnOriginal: clocks.spawnOriginal,
              track,
              readStable: io.readStable,
              canonical: io.canonical,
              build,
              proof: Object.freeze({
                bindingSha256: sha(bindingBytes),
                buildExpectationsSha256: sha(expectationBytes),
              }),
            }),
          ]),
        );
      } catch {
        uncertain = true;
        throw Error("runtime-binding-unavailable");
      }
      const captured = track(
        construction.then(
          (value) => {
            try {
              const result = object(value);
              const resolve = result.resolve,
                joinCapability = result.join,
                receiptCapability = result.receipt;
              assert(
                typeof resolve === "function" &&
                  typeof joinCapability === "function" &&
                  typeof receiptCapability === "function",
              );
              // Snapshot capabilities once and preserve the original receiver.
              session = Object.freeze({
                resolve: /** @type {RuntimeSession['resolve']} */ (resolve).bind(result),
                join: /** @type {RuntimeSession['join']} */ (joinCapability).bind(result),
                receipt: /** @type {RuntimeSession['receipt']} */ (receiptCapability).bind(result),
              });
            } catch {
              uncertain = true;
              throw Error("runtime-binding-unavailable");
            }
            return session;
          },
          () => {
            // A rejected construction may already own resources without returning
            // their join capability. Rejection is never a no-acquisition proof.
            uncertain = true;
            throw Error("runtime-binding-unavailable");
          },
        ),
      );
      session = await clocks.wait(captured, a.workEnd);
      workFence(a.workEnd);
      let phases = 0,
        resolving = false;
      return Object.freeze({
        resolve: async (/** @type {TrustInput} */ trust) => {
          if (failed || uncertain || activeDrains > 0 || !session || phases >= 3 || resolving) {
            failed = true;
            throw Error("runtime-binding-unavailable");
          }
          assert(
            trust.resourcesPath === a.resourcesPath &&
              trust.nodeExecPath === a.nodeExecPath &&
              trust.platform === a.platform &&
              trust.arch === a.arch,
            "runtime-binding-unavailable",
          );
          const previous = epochs[epochs.length - 1];
          if (previous.original) {
            if (!previous.settled || !previous.joined || epochs.length >= 3) {
              failed = true;
              throw Error("runtime-binding-unavailable");
            }
            epochs.push(newEpoch());
          }
          resolving = true;
          const phase = phases++,
            limit = phase === 2 ? a.originalEnd : a.workEnd;
          try {
            if (phase < 2) workFence(limit);
            else assert(clocks.now() < limit);
            const original = track(session.resolve(Object.freeze({ ...trust })));
            const description = await clocks.wait(original, limit);
            if (phase < 2) workFence(limit);
            else assert(clocks.now() < limit);
            assert(
              description.resourceDigest === a.resourceDigest &&
                description.version === "6.5.0" &&
                description.adapterVersion === "owned-static-v1",
            );
            return Object.freeze({ ...description });
          } catch {
            failed = true;
            throw Error("runtime-binding-unavailable");
          } finally {
            resolving = false;
          }
        },
        join,
        receipt,
      });
    } catch {
      failed = true;
      throw Error("runtime-binding-unavailable");
    }
  }
  /** Does not track itself. Snapshot original transactions; drain despite work cancellation.
   * @param {number} end */
  async function join(end) {
    activeDrains++;
    const epoch = epochs[epochs.length - 1];
    const limit = admission ? Math.min(end, admission.originalEnd) : end;
    try {
      const originals = [...pending];
      assert(Number.isSafeInteger(limit) && clocks.now() < limit);
      await clocks.wait(Promise.allSettled(originals), limit);
      assert(clocks.now() < limit && pending.size === 0);
      if (session) {
        if (!epoch.original) {
          epoch.original = session.join(limit);
          void epoch.original.then(
            () => {
              epoch.settled = true;
              return undefined;
            },
            () => {
              epoch.settled = true;
              uncertain = true;
            },
          );
        }
        const joined = await clocks.wait(epoch.original, limit);
        assert(
          clocks.now() < limit && joined.joined && !joined.uncertain && joined.pendingIO === 0,
        );
        epoch.joined = true;
      }
    } catch {
      uncertain = true;
    } finally {
      activeDrains--;
    }
    const pendingIO =
      pending.size + ownedFDs.size + epochs.filter((row) => row.original && !row.settled).length;
    return Object.freeze({
      joined: !uncertain && pendingIO === 0,
      uncertain,
      pendingIO,
      attestation: attestationReceipt(),
    });
  }

  /** @returns {AttestationLedger|null} */
  function attestationReceipt() {
    try {
      return session?.receipt()?.attestation ?? null;
    } catch {
      diagnosticFailed = true;
      return null;
    }
  }
  /** @returns {PrivateBindingReceipt|null} */
  function receipt() {
    if (!proof) return null;
    const attestation = attestationReceipt();
    return Object.freeze({
      ...proof,
      attestation,
      diagnosticFailed,
      incomplete:
        uncertain ||
        ownedFDs.size > 0 ||
        pending.size > 0 ||
        epochs.some((row) => row.original && !row.settled),
    });
  }
  return Object.freeze({ create, join, receipt });
}
