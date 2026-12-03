// Test-only owned bytes and injected module ports. No vendor/native/child runs.
import { mkdir, mkdtemp, writeFile, chmod, realpath, readdir, lstat, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { fixture, hash } from "./test-fixture.mjs";
import { inventoryDigest, snapshotFileListDigest } from "./protocol.mjs";
import { createContextLoader } from "./context.mjs";
/** @type {string[]} */ const owned = [];
export async function cleanupFixtures() {
  async function writable(/** @type {string} */ root) {
    for (const name of await readdir(root)) {
      const full = path.join(root, name),
        s = await lstat(full);
      if (s.isDirectory() && !s.isSymbolicLink()) {
        await chmod(full, 0o700);
        await writable(full);
      }
    }
  }
  for (const root of owned.splice(0)) {
    await writable(root);
    await rm(root, { recursive: true, force: true });
  }
}
/** @param {{binding?:boolean}} [options] */
export async function ownedContext(options = {}) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "rea-controller-")));
  owned.push(root);
  const rea = `${root}/App.app/Contents/Resources/rea`,
    jobRoot = `${root}/job`,
    helper = `${root}/App.app/Contents/Frameworks/App Helper.app/Contents/MacOS/App Helper`;
  const { manifest, files, descriptor } = fixture();
  const worker =
    "overlay-v1/runtime/node_modules/rea-agents/dist/composition/javascriptAnalysisWorkerProcess.js";
  files[worker] = "unexecuted-fixture-worker";
  manifest.inventory.push({
    path: worker,
    bytes: Buffer.byteLength(files[worker]),
    sha256: hash(files[worker]),
  });
  if (options.binding) {
    // Focused test binding only: no signer/tools/provider/vendor or target code.
    // It exercises loader/context composition, never real 2A attestation.
    files["runtime-binding-v1/binding.mjs"] = `export const bindingVersion='runtime-binding-v1';
export function createParentSession(){throw Error("child-must-not-call-parent")}
export function createSession(admission){
 const description=Object.freeze({resourceDigest:admission.resourceDigest,version:'6.5.0',adapterVersion:'owned-static-v1'});
 return Object.freeze({resolve:async()=>description,join:async()=>({joined:true,uncertain:false,pendingIO:0,attestation:null}),receipt:()=>null});
}
`;
    files["runtime-binding-v1/build-expectations.json"] = JSON.stringify({
      schemaVersion: 1,
      bindingVersion: "runtime-binding-v1",
      profileVersion: "owned-static-attestation-v2",
      budgetPolicy: "parent39-child39-v1",
      parentBootstrapPolicy: "owned-root1-plus-parent39-v1",
    });
    for (const name of [
      "runtime-binding-v1/binding.mjs",
      "runtime-binding-v1/build-expectations.json",
    ])
      manifest.inventory.push({
        path: name,
        bytes: Buffer.byteLength(files[name]),
        sha256: hash(files[name]),
      });
  }
  manifest.inventory.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
  manifest.inventorySha256 = inventoryDigest(manifest.inventory);
  const manifestText = JSON.stringify(manifest);
  descriptor.resourceDigest = hash(manifestText);
  const target = "const answer = 42;\n",
    rows = [{ path: "main.js", bytes: Buffer.byteLength(target), sha256: hash(target) }];
  descriptor.snapshot = {
    fileListDigest: snapshotFileListDigest(rows),
    files: 1,
    totalBytes: Buffer.byteLength(target),
  };
  async function put(/** @type {string} */ file, /** @type {string} */ data, mode = 0o600) {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(file, data, { mode });
  }
  for (const [name, bytes] of Object.entries(files)) await put(`${rea}/${name}`, bytes);
  await put(`${rea}/runtime-manifest.json`, manifestText);
  await put(helper, "helper");
  await put(`${jobRoot}/job.json`, JSON.stringify(descriptor));
  await chmod(jobRoot, 0o700);
  await put(`${jobRoot}/snapshot/main.js`, target, 0o444);
  await chmod(`${jobRoot}/snapshot`, 0o500);
  await put(`${jobRoot}/snapshot-manifest.json`, JSON.stringify(rows), 0o400);
  for (const name of ["home", "tmp", "cache"]) await mkdir(`${jobRoot}/${name}`, { mode: 0o700 });
  let resolutions = 0;
  const ports = {
    now: () => 1000,
    wait: async (/** @type {Promise<unknown>} */ promise, /** @type {number} */ _end) => promise,
    runtimeFactory: {
      async create() {
        return {
          async resolve() {
            resolutions++;
            return {
              resourceDigest: descriptor.resourceDigest,
              version: /** @type {const} */ ("6.5.0"),
              adapterVersion: /** @type {const} */ ("owned-static-v1"),
            };
          },
          async join() {
            return { joined: true, uncertain: false, pendingIO: 0, attestation: null };
          },
          receipt() {
            return null;
          },
        };
      },
      async join() {
        return { joined: true, uncertain: false, pendingIO: 0, attestation: null };
      },
      receipt() {
        return null;
      },
    },
  };
  const input = {
    entryUrl: pathToFileURL(`${rea}/runner-v1/entry.mjs`).href,
    jobRoot,
    originalEnd: descriptor.endMonotonicMs,
    execPath: helper,
    uid: process.getuid?.() ?? -1,
    platform: "darwin",
    arch: "arm64",
  };
  const loader = createContextLoader(ports);
  return {
    root,
    rea,
    jobRoot,
    helper,
    manifest,
    descriptor,
    input,
    ports,
    loader,
    resolutions: () => resolutions,
  };
}
