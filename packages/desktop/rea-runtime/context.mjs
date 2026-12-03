import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, lstat, realpath, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseDescriptor, parseManifest, snapshotFileListDigest, LIMITS } from "./protocol.mjs";
/** @typedef {{path:string,bytes:number,sha256:string}} Row */
/** @typedef {{schemaVersion:1,kind:string,jobId:string,nonce:string,owner:{installId:string,hostId:string,workspaceId:string},snapshot:{fileListDigest:string,files:number,totalBytes:number},resourceDigest:string,endMonotonicMs:number,workEndMonotonicMs:number,policyVersion:string}} Descriptor */
/** @typedef {{resourceDigest:string,version:'6.5.0',adapterVersion:'owned-static-v1'}} TrustedDescription */
/** @typedef {{runtimeFactory:import('./runtime-binding.mjs').RuntimeFactory,now:()=>number,wait:<T>(promise:Promise<T>,end:number)=>Promise<T>,cancelled?:()=>boolean}} ContextPorts */
/** @typedef {{descriptor:Descriptor,manifest:import('./protocol.mjs').Manifest,jobRoot:string,reaRoot:string,dist:string,helper:string,worker:string,snapshot:string,environment:Record<string,string>,native:{identity:{path:string,sha256:string},group:{path:string,sha256:string}},verify:(end:number)=>Promise<void>,hash:(file:string)=>Promise<string>,write:(name:string,bytes:string,end:number)=>Promise<void>,joinIO:(end:number)=>Promise<void>,pendingIO:()=>number,realpath:(file:string)=>Promise<string>,lstat:(file:string)=>Promise<import('node:fs').Stats>,track:<T>(promise:Promise<T>)=>Promise<T>}} ContextData */
/** @type {WeakMap<object,ContextData>} */ const contexts = new WeakMap();
/** Reject forged capabilities. Internal controller boundary only, never an RPC DTO. @param {object} context */
export function contextData(context) {
  const data = contexts.get(context);
  assert(data, "invalid-context");
  return data;
}
/** @param {string} jobRoot */
export function environment(jobRoot) {
  return Object.freeze({
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    LANG: "en_US.UTF-8",
    TZ: "UTC",
    HOME: `${jobRoot}/home`,
    TMPDIR: `${jobRoot}/tmp`,
    TMP: `${jobRoot}/tmp`,
    TEMP: `${jobRoot}/tmp`,
    XDG_CACHE_HOME: `${jobRoot}/cache`,
    ELECTRON_RUN_AS_NODE: "1",
    NO_UPDATE_NOTIFIER: "1",
  });
}
/** @param {{entryUrl:string,jobRoot:string,execPath:string,uid:number,platform:string,arch:string}} input */
function derivePaths(input) {
  const entry = fileURLToPath(input.entryUrl),
    runnerRoot = path.dirname(entry),
    reaRoot = path.dirname(runnerRoot),
    resourcesPath = path.dirname(reaRoot),
    contents = path.dirname(resourcesPath);
  assert(entry === path.join(resourcesPath, "rea/runner-v1/entry.mjs"), "entry-path");
  assert(
    path.basename(resourcesPath) === "Resources" &&
      path.basename(contents) === "Contents" &&
      path.dirname(contents).endsWith(".app"),
    "app-root",
  );
  assert(
    path.isAbsolute(input.jobRoot) &&
      path.normalize(input.jobRoot) === input.jobRoot &&
      input.jobRoot !== "/",
    "job-path",
  );
  assert(
    !input.jobRoot.startsWith(`${reaRoot}/`) &&
      !reaRoot.startsWith(`${input.jobRoot}/`) &&
      input.jobRoot !== reaRoot,
    "job-resource-overlap",
  );
  assert(Number.isSafeInteger(input.uid) && input.uid >= 0, "uid");
  const jobRoot = input.jobRoot;
  return { reaRoot, resourcesPath, contents, jobRoot };
}
/** Local trusted composition, not a public admission API. The mandatory resolver
 * port reuses the host's complete 2A resource+subtree+signature checks and returns
 * only its safe description. External unsigned fixtures must provide an explicit
 * separately reviewed resolver; the direct entry never reads a bypass flag.
 * @param {ContextPorts} ports
 */
export function createContextLoader(ports) {
  assert(
    typeof ports.runtimeFactory.create === "function" &&
      typeof ports.runtimeFactory.join === "function" &&
      typeof ports.now === "function" &&
      typeof ports.wait === "function",
  );
  /** @param {{entryUrl:string,jobRoot:string,originalEnd:number,execPath:string,uid:number,platform:string,arch:string}} input */
  async function load(input) {
    assert(
      Number.isSafeInteger(input.originalEnd) &&
        input.originalEnd >= 0 &&
        input.originalEnd - ports.now() <= 90000 &&
        ports.now() < input.originalEnd - 10000,
      "original-deadline",
    );
    const originalWorkEnd = input.originalEnd - 10000;
    const { reaRoot, resourcesPath, contents, jobRoot } = derivePaths(input);
    let preparing = true;
    function preparationFence() {
      if (preparing) assert(!ports.cancelled?.(), "owner-cancelled");
    }
    /** @type {Set<Promise<unknown>>} */ const pending = new Set();
    /** @template T @param {Promise<T>} promise */ function track(promise) {
      pending.add(promise);
      void promise.then(
        () => pending.delete(promise),
        () => pending.delete(promise),
      );
      return promise;
    }
    /** @template T @param {Promise<T>} promise @param {number} end */ function bounded(
      promise,
      end,
    ) {
      return ports.wait(track(promise), end);
    }
    /** @param {string} file @param {boolean} [directory] */ async function canonical(
      file,
      directory = false,
    ) {
      preparationFence();
      assert(path.isAbsolute(file) && path.normalize(file) === file, "canonical-path");
      let current = path.parse(file).root;
      const parts = file.slice(current.length).split(path.sep).filter(Boolean);
      for (const [index, part] of parts.entries()) {
        current = path.join(current, part);
        const info = await lstat(current);
        assert(
          !info.isSymbolicLink() &&
            (index < parts.length - 1 || directory ? info.isDirectory() : info.isFile()),
          "symlink-or-kind",
        );
      }
      assert((await realpath(file)) === file, "canonical-path");
    }
    /** @param {Awaited<ReturnType<typeof lstat>>} a @param {Awaited<ReturnType<typeof lstat>>} b */ function stable(
      a,
      b,
    ) {
      return (
        a.dev === b.dev &&
        a.ino === b.ino &&
        a.size === b.size &&
        a.mode === b.mode &&
        a.uid === b.uid &&
        a.nlink === b.nlink &&
        a.mtimeMs === b.mtimeMs &&
        a.ctimeMs === b.ctimeMs
      );
    }
    /** @param {string} file @param {number} cap @param {boolean} [capture] */ async function checked(
      file,
      cap,
      capture = false,
    ) {
      await canonical(file);
      const before = await lstat(file);
      assert(before.isFile() && before.size <= cap, "file-bound");
      const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const opened = await fd.stat();
        assert(stable(before, opened), "file-changed");
        const digest = createHash("sha256"),
          buffer = Buffer.alloc(65536);
        /** @type {Buffer[]} */ const chunks = [];
        let count = 0;
        for (;;) {
          const r = await fd.read(buffer, 0, buffer.length, null);
          if (!r.bytesRead) break;
          count += r.bytesRead;
          assert(count <= cap && count <= opened.size, "file-changed");
          digest.update(buffer.subarray(0, r.bytesRead));
          if (capture) chunks.push(Buffer.from(buffer.subarray(0, r.bytesRead)));
        }
        assert(
          count === opened.size &&
            stable(opened, await fd.stat()) &&
            stable(opened, await lstat(file)),
          "file-changed",
        );
        return {
          sha256: digest.digest("hex"),
          bytes: count,
          data: capture ? Buffer.concat(chunks) : Buffer.alloc(0),
          stat: opened,
        };
      } finally {
        await fd.close();
      }
    }
    await bounded(canonical(jobRoot, true), originalWorkEnd);
    const jobStat = await bounded(lstat(jobRoot), originalWorkEnd);
    assert(jobStat.uid === input.uid && (jobStat.mode & 0o077) === 0, "private-job");
    // The source-issued descriptor is bounded before a deadline can be trusted.
    const source = await bounded(
      checked(`${jobRoot}/job.json`, LIMITS.descriptorBytes, true),
      originalWorkEnd,
    );
    assert(
      source.stat.uid === input.uid && source.stat.nlink === 1 && (source.stat.mode & 0o077) === 0,
      "descriptor-owner",
    );
    const descriptor = /** @type {Descriptor} */ (
        /** @type {unknown} */ (parseDescriptor(source.data, ports.now()))
      ),
      workEnd = descriptor.workEndMonotonicMs;
    assert(descriptor.endMonotonicMs === input.originalEnd, "descriptor-deadline-mismatch");
    const admission = Object.freeze({
      schemaVersion: /** @type {const} */ (1),
      jobRoot,
      descriptorSha256: source.sha256,
      jobId: descriptor.jobId,
      nonce: descriptor.nonce,
      owner: Object.freeze({ ...descriptor.owner }),
      resourceDigest: descriptor.resourceDigest,
      originalEnd: input.originalEnd,
      workEnd,
      uid: input.uid,
      resourcesPath,
      nodeExecPath: input.execPath,
      platform: input.platform,
      arch: input.arch,
    });
    // Track the factory original before its deadline view. Entry retains the
    // factory registry independently, including when construction never returns.
    const sessionOriginal = track(ports.runtimeFactory.create(admission));
    const session = await bounded(sessionOriginal, workEnd);
    preparationFence();
    const trustInput = Object.freeze({
      resourcesPath,
      nodeExecPath: input.execPath,
      platform: input.platform,
      arch: input.arch,
    });
    const description = await bounded(session.resolve(trustInput), workEnd);
    assert(
      description.resourceDigest === descriptor.resourceDigest &&
        description.version === "6.5.0" &&
        description.adapterVersion === "owned-static-v1",
      "runtime-binding",
    );
    const manifestBytes = await bounded(
        checked(`${reaRoot}/runtime-manifest.json`, LIMITS.manifestBytes, true),
        workEnd,
      ),
      manifest = parseManifest(manifestBytes.data);
    assert(manifestBytes.sha256 === descriptor.resourceDigest, "resource-digest");
    const helper = path.join(contents, manifest.helper.relativePath);
    assert(helper === input.execPath, "exec-path");
    const dist = `${reaRoot}/overlay-v1/runtime/node_modules/rea-agents/dist`,
      worker = `${dist}/composition/javascriptAnalysisWorkerProcess.js`;
    assert(
      manifest.inventory.some((row) => `${reaRoot}/${row.path}` === worker),
      "worker-inventory",
    );
    const snapshotSource = await bounded(
      checked(`${jobRoot}/snapshot-manifest.json`, 524288, true),
      workEnd,
    );
    assert(
      snapshotSource.stat.uid === input.uid &&
        snapshotSource.stat.nlink === 1 &&
        (snapshotSource.stat.mode & 0o222) === 0,
      "snapshot-manifest-owner",
    );
    /** @type {unknown} */ const snapshotValue = JSON.parse(
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(snapshotSource.data),
    );
    const snapshotDigest = snapshotFileListDigest(snapshotValue);
    assert(
      snapshotDigest === descriptor.snapshot.fileListDigest &&
        snapshotSource.sha256 === snapshotDigest,
      "snapshot-digest",
    );
    const rows = /** @type {Row[]} */ (snapshotValue),
      snapshot = `${jobRoot}/snapshot`;
    assert(
      rows.length === descriptor.snapshot.files &&
        rows.reduce((sum, row) => sum + row.bytes, 0) === descriptor.snapshot.totalBytes,
      "snapshot-counts",
    );
    /** @param {number} end */ async function verifySnapshot(end) {
      const names = new Set(rows.map((row) => row.path));
      const directories = new Set();
      for (const row of rows) {
        let p = path.posix.dirname(row.path);
        while (p !== ".") {
          directories.add(p);
          p = path.posix.dirname(p);
        }
      }
      await bounded(canonical(snapshot, true), end);
      const rootStat = await bounded(lstat(snapshot), end);
      assert(rootStat.uid === input.uid && (rootStat.mode & 0o222) === 0, "snapshot-root");
      let entries = 0;
      /** @param {string} relative */ async function walk(relative) {
        for (const name of await readdir(path.join(snapshot, relative))) {
          assert(++entries <= 512, "snapshot-entries");
          const rel = relative ? `${relative}/${name}` : name;
          const full = `${snapshot}/${rel}`,
            stat = await lstat(full);
          assert(
            !stat.isSymbolicLink() && stat.uid === input.uid && (stat.mode & 0o222) === 0,
            "snapshot-owner",
          );
          if (stat.isDirectory()) {
            assert(directories.has(rel), "snapshot-extra");
            await walk(rel);
          } else {
            assert(names.delete(rel) && stat.isFile() && stat.nlink === 1, "snapshot-extra");
          }
        }
      }
      await bounded(track(walk("")), end);
      assert(names.size === 0, "snapshot-missing");
      for (const row of rows) {
        const file = await bounded(checked(`${snapshot}/${row.path}`, 2097152), end);
        assert(file.bytes === row.bytes && file.sha256 === row.sha256, "snapshot-file");
      }
    }
    await verifySnapshot(workEnd);
    for (const directory of ["home", "tmp", "cache"]) {
      const full = `${jobRoot}/${directory}`;
      await bounded(canonical(full, true), workEnd);
      const stat = await bounded(lstat(full), workEnd);
      assert(stat.uid === input.uid && (stat.mode & 0o077) === 0, "private-directory");
    }
    /** Only fixed controller artifacts and exact native copies may be created.
     * O_EXCL preserves any existing bytes; observed parent/FD fences supplement
     * the actual job-only Seatbelt write boundary (not an atomic path guarantee).
     * @param {string} name @param {Buffer} bytes @param {number} end */
    async function exclusive(name, bytes, end) {
      preparationFence();
      assert(ports.now() < end, "write-deadline");
      assert(
        [
          "evidence.json",
          "partial-evidence.json",
          "report.json",
          "receipt.json",
          "observer",
          "group-observer",
        ].includes(name),
        "output-name",
      );
      await canonical(jobRoot, true);
      const parent = await lstat(jobRoot);
      assert(
        parent.dev === jobStat.dev &&
          parent.ino === jobStat.ino &&
          parent.uid === input.uid &&
          (parent.mode & 0o077) === 0,
        "job-parent-changed",
      );
      assert(ports.now() < end, "write-deadline");
      const destination = `${jobRoot}/${name}`,
        fd = await open(
          destination,
          constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
          0o600,
        );
      try {
        const birth = await fd.stat();
        assert(birth.isFile() && birth.uid === input.uid && birth.nlink === 1, "output-owner");
        await fd.writeFile(bytes);
        await fd.sync();
        if (!name.endsWith(".json")) await fd.chmod(0o500);
        const final = await fd.stat();
        assert(final.size === bytes.length, "output-size");
        await canonical(destination);
        assert(stable(final, await lstat(destination)), "output-changed");
      } finally {
        await fd.close();
      }
    }
    for (const item of manifest.native) {
      const native = await bounded(
        checked(`${reaRoot}/${item.path}`, LIMITS.fileBytes, true),
        workEnd,
      );
      assert(native.sha256 === item.signedSha256, "native-source");
      await bounded(
        exclusive(item.role === "identity" ? "observer" : "group-observer", native.data, workEnd),
        workEnd,
      );
    }
    const native = {
      identity: { path: `${jobRoot}/observer`, sha256: manifest.native[0].signedSha256 },
      group: { path: `${jobRoot}/group-observer`, sha256: manifest.native[1].signedSha256 },
    };
    /** @param {number} end */ async function verify(end) {
      const renewed = await bounded(session.resolve(trustInput), end);
      assert(
        renewed.resourceDigest === descriptor.resourceDigest &&
          renewed.version === "6.5.0" &&
          renewed.adapterVersion === "owned-static-v1",
        "resource-drift",
      );
      assert(
        (await bounded(checked(`${jobRoot}/job.json`, LIMITS.descriptorBytes), end)).sha256 ===
          source.sha256,
        "descriptor-drift",
      );
      assert(
        (await bounded(checked(`${jobRoot}/snapshot-manifest.json`, 524288), end)).sha256 ===
          snapshotDigest,
        "snapshot-manifest-drift",
      );
      await verifySnapshot(end);
      for (const item of Object.values(native)) {
        const file = await bounded(checked(item.path, LIMITS.fileBytes), end);
        assert(
          file.sha256 === item.sha256 &&
            file.stat.uid === input.uid &&
            file.stat.nlink === 1 &&
            (file.stat.mode & 0o222) === 0,
          "native-copy-drift",
        );
      }
    }
    const data = {
      descriptor,
      manifest,
      jobRoot,
      reaRoot,
      dist,
      helper,
      worker,
      snapshot,
      environment: environment(jobRoot),
      native,
      verify,
      track,
      realpath: (/** @type {string} */ file) => track(realpath(file)),
      lstat: (/** @type {string} */ file) => track(lstat(file)),
      hash: async (/** @type {string} */ file) => (await track(checked(file, 536870912))).sha256,
      write: async (
        /** @type {string} */ name,
        /** @type {string} */ bytes,
        /** @type {number} */ end,
      ) => {
        assert(Buffer.byteLength(bytes) <= 2097152, "artifact-bound");
        assert(ports.now() < end, "write-deadline");
        await bounded(exclusive(name, Buffer.from(bytes), end), end);
      },
      joinIO: async (/** @type {number} */ end) => {
        // The join operation is deliberately not added to its own pending set.
        await ports.wait(Promise.allSettled(pending), end);
        const runtimeJoin = ports.runtimeFactory.join(end);
        void runtimeJoin.catch(() => undefined);
        const joined = await ports.wait(runtimeJoin, end);
        assert(
          ports.now() < end && joined.joined && !joined.uncertain && joined.pendingIO === 0,
          "runtime-binding-io",
        );
        assert(pending.size === 0, "pending-io");
      },
      pendingIO: () => pending.size,
    };
    preparing = false;
    const capability = Object.freeze({});
    contexts.set(capability, data);
    return capability;
  }
  return Object.freeze({ load });
}
