import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import {
  LIMITS,
  parseManifest,
  type Manifest,
  type InventoryRow,
} from "../../rea-runtime/protocol.mjs";

export interface RuntimeExpectations {
  /** Build-owned identity, never supplied by an RPC or read from the manifest. */
  productName: string;
  teamId: string;
  upstream: Manifest["upstream"];
  patches: Manifest["patches"];
  runnerSourceInventorySha256: string;
  native: { role: "identity" | "group"; sourceTreeSha256: string; buildMetadataSha256: string }[];
}
export interface SignatureRequest {
  appRoot: string;
  manifestSha256: string;
  helperPath: string;
  frameworkPath: string;
  nativePaths: string[];
  expectedTeamId: string;
  policy: "rea-native-minimal-v1";
  /** Exact parsed claimed identities to compare with actual code metadata. */
  manifest: Readonly<Manifest>;
}
export interface SignatureAttestation {
  verifySignatures(
    request: SignatureRequest,
  ): Promise<
    | { verified: true; manifestSha256: string; teamId: string }
    | { verified: false; reason: "invalid" | "unavailable" }
  >;
}
export type RuntimeFailure =
  | "unsupported_platform"
  | "bundle_missing"
  | "manifest_invalid"
  | "resource_mismatch"
  | "helper_invalid"
  | "signature_unverified"
  | "signature_invalid";
declare const runtimeBrand: unique symbol;
export interface ValidatedRuntime {
  readonly [runtimeBrand]: true;
}
interface RuntimeData {
  manifestDigest: string;
  manifest: Manifest;
  root: string;
  helper: string;
  framework: string;
}
const validated = new WeakMap<ValidatedRuntime, RuntimeData>();
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
function sameStat(a: Awaited<ReturnType<typeof lstat>>, b: Awaited<ReturnType<typeof lstat>>) {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeMs === b.mtimeMs &&
    a.ctimeMs === b.ctimeMs &&
    a.mode === b.mode
  );
}
async function noSymlinkComponents(file: string, directory = false): Promise<void> {
  const absolute = path.resolve(file);
  if (absolute !== file) throw new Error("path");
  let current = path.parse(file).root;
  const pieces = file.slice(current.length).split(path.sep).filter(Boolean);
  for (const [index, piece] of pieces.entries()) {
    current = path.join(current, piece);
    const stat = await lstat(current);
    if (
      stat.isSymbolicLink() ||
      (index < pieces.length - 1 || directory ? !stat.isDirectory() : !stat.isFile())
    )
      throw new Error("path");
  }
  if ((await realpath(file)) !== file) throw new Error("canonical");
}
async function readStable(file: string, cap: number): Promise<Buffer> {
  await noSymlinkComponents(file);
  const before = await lstat(file);
  if (!before.isFile() || before.size > cap) throw new Error("size");
  const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = await fd.stat();
    if (!sameStat(before, opened)) throw new Error("changed");
    const data = Buffer.alloc(opened.size + 1);
    let count = 0;
    while (count < data.length) {
      const result = await fd.read(data, count, data.length - count, null);
      if (!result.bytesRead) break;
      count += result.bytesRead;
    }
    if (
      count !== opened.size ||
      !sameStat(opened, await fd.stat()) ||
      !sameStat(opened, await lstat(file))
    )
      throw new Error("changed");
    return data.subarray(0, count);
  } finally {
    await fd.close();
  }
}
async function hashStable(file: string, cap: number): Promise<string> {
  await noSymlinkComponents(file);
  const before = await lstat(file);
  if (!before.isFile() || before.size > cap) throw new Error("size");
  const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = await fd.stat();
    if (!sameStat(before, opened)) throw new Error("changed");
    const buffer = Buffer.alloc(65536),
      hash = createHash("sha256");
    let count = 0;
    for (;;) {
      const result = await fd.read(buffer, 0, buffer.length, null);
      if (!result.bytesRead) break;
      count += result.bytesRead;
      if (count > cap || count > opened.size) throw new Error("changed");
      hash.update(buffer.subarray(0, result.bytesRead));
    }
    if (
      count !== opened.size ||
      !sameStat(opened, await fd.stat()) ||
      !sameStat(opened, await lstat(file))
    )
      throw new Error("changed");
    return hash.digest("hex");
  } finally {
    await fd.close();
  }
}
/** Internal inventory seam for controlled scheduling tests, not runtime configuration. */
export interface InventoryPorts {
  readdir(directory: string): Promise<string[]>;
  lstat(file: string): Promise<Stats>;
  hashStable(file: string, cap: number): Promise<string>;
}
const realInventoryPorts: InventoryPorts = { readdir, lstat, hashStable };
export async function inspectPackagedReaInventory(
  root: string,
  manifest: Manifest,
  ports: InventoryPorts = realInventoryPorts,
): Promise<InventoryRow[]> {
  const observed: InventoryRow[] = [];
  const expected = new Map(manifest.inventory.map((row) => [row.path, row]));
  const requiredDirectories = new Set<string>();
  for (const name of expected.keys()) {
    let parent = path.posix.dirname(name);
    while (parent !== ".") {
      requiredDirectories.add(parent);
      parent = path.posix.dirname(parent);
    }
  }
  let files = 0,
    bytes = 0,
    directories = 0;
  const active = new Set<Promise<void>>();
  let failed = false;
  let firstFailure: unknown;
  function fail(error: unknown): void {
    if (!failed) {
      failed = true;
      firstFailure = error;
    }
  }
  async function admit(absolute: string, row: InventoryRow): Promise<void> {
    while (active.size >= 4) {
      await Promise.race(active);
      if (failed) throw firstFailure;
    }
    if (failed) throw firstFailure;
    const task: Promise<void> = ports
      .hashStable(absolute, LIMITS.fileBytes)
      .then((digest) => {
        if (digest !== row.sha256) throw new Error("digest");
        return undefined;
      })
      .catch(fail);
    active.add(task);
    void task.finally(() => {
      active.delete(task);
    });
  }
  async function walk(relative: string): Promise<void> {
    for (const name of await ports.readdir(path.join(root, relative))) {
      if (failed) throw firstFailure;
      const child = relative ? `${relative}/${name}` : name;
      const absolute = path.join(root, child),
        stat = await ports.lstat(absolute);
      if (stat.isSymbolicLink()) throw new Error("symlink");
      if (stat.isDirectory()) {
        if (!requiredDirectories.has(child) || ++directories > LIMITS.directories)
          throw new Error("directory");
        await walk(child);
      } else {
        if (!relative && name === "runtime-manifest.json") continue;
        const row = expected.get(child);
        if (!stat.isFile() || !row || ++files > LIMITS.files || row.bytes !== stat.size)
          throw new Error("inventory");
        bytes += stat.size;
        if (bytes > LIMITS.totalBytes) throw new Error("digest");
        observed.push({ path: child, bytes: stat.size, sha256: row.sha256 });
        expected.delete(child);
        await admit(absolute, row);
      }
    }
  }
  try {
    await walk("");
    if (expected.size) throw new Error("missing");
  } catch (error) {
    fail(error);
  }
  await Promise.all(active);
  if (failed) throw firstFailure;
  return observed;
}
/** The baseState/expectedManifest algorithms in rea-overlay.cjs hash all payload
 * rows (including the inherited base manifest), with relative paths and its
 * ordinal JS path comparator. Overlay metadata remains outside runtime/.
 * Runner-v1 uses the same explicit row encoding with no self-exclusion.
 */
function verifyOwnedSubtrees(rows: InventoryRow[], expected: RuntimeExpectations): void {
  function subtree(prefix: string): string {
    const files = rows
      .filter((row) => row.path.startsWith(prefix))
      .map((row) => ({ path: row.path.slice(prefix.length), bytes: row.bytes, sha256: row.sha256 }))
      .sort((a, b) => {
        if (a.path < b.path) return -1;
        if (a.path > b.path) return 1;
        return 0;
      });
    if (!files.length) throw new Error("missing-subtree");
    return sha(Buffer.from(JSON.stringify(files)));
  }
  function file(name: string): string {
    const row = rows.find((item) => item.path === name);
    if (!row) throw new Error("missing-binding");
    return row.sha256;
  }
  const actual = [
    subtree("base/"),
    subtree("overlay-v1/runtime/"),
    subtree("runner-v1/"),
    file("base/manifest.json"),
    file("base/package-lock.json"),
    file("overlay-v1/manifest.json"),
  ];
  const trusted = [
    expected.upstream.baseTreeSha256,
    expected.upstream.overlayTreeSha256,
    expected.runnerSourceInventorySha256,
    expected.upstream.baseManifestSha256,
    expected.upstream.lockSha256,
    expected.upstream.overlayManifestSha256,
  ];
  if (actual.some((digest, index) => digest !== trusted[index])) throw new Error("subtree-binding");
  // Only the emitted metadata and exact runtime tree belong to this container.
  if (
    rows.some(
      (row) =>
        row.path.startsWith("overlay-v1/") &&
        row.path !== "overlay-v1/manifest.json" &&
        !row.path.startsWith("overlay-v1/runtime/"),
    )
  )
    throw new Error("unexpected-overlay-resource");
}
function trustedMatches(manifest: Manifest, expected: RuntimeExpectations): boolean {
  return (
    Object.entries(manifest.upstream).every(
      ([key, value]) => expected.upstream[key as keyof Manifest["upstream"]] === value,
    ) &&
    JSON.stringify(manifest.patches) === JSON.stringify(expected.patches) &&
    manifest.runner.sourceInventorySha256 === expected.runnerSourceInventorySha256 &&
    expected.native.length === 2 &&
    expected.native.every((item, index) => {
      const actual = manifest.native[index];
      return (
        actual?.role === item.role &&
        actual.sourceTreeSha256 === item.sourceTreeSha256 &&
        actual.buildMetadataSha256 === item.buildMetadataSha256
      );
    })
  );
}
function manifestMatchesContext(
  manifest: Manifest,
  expected: RuntimeExpectations,
  contents: string,
  helper: string,
): boolean {
  return !(
    !trustedMatches(manifest, expected) ||
    manifest.helper.relativePath !== path.relative(contents, helper).split(path.sep).join("/") ||
    manifest.helper.teamId !== expected.teamId ||
    manifest.framework.teamId !== expected.teamId ||
    manifest.signing.outerTeamId !== expected.teamId ||
    manifest.native.some((item) => item.teamId !== expected.teamId)
  );
}
export async function resolvePackagedReaRuntime(
  input: {
    resourcesPath: string | undefined;
    nodeExecPath: string;
    platform: string;
    arch: string;
  },
  expected: RuntimeExpectations,
  attestation?: SignatureAttestation,
): Promise<
  | { state: "unavailable"; reason: RuntimeFailure }
  | { state: "configured"; runtime: ValidatedRuntime }
> {
  const fail = (reason: RuntimeFailure) => ({ state: "unavailable" as const, reason });
  if (input.platform !== "darwin" || input.arch !== "arm64") return fail("unsupported_platform");
  if (!input.resourcesPath) return fail("bundle_missing");
  let phase: RuntimeFailure = "helper_invalid";
  try {
    if (
      !/^[A-Za-z0-9][A-Za-z0-9 -]{0,79}$/u.test(expected.productName) ||
      !/^[A-Za-z0-9]{1,64}$/u.test(expected.teamId)
    )
      return fail("helper_invalid");
    const contents = path.dirname(input.resourcesPath),
      appRoot = path.dirname(contents);
    if (
      path.basename(contents) !== "Contents" ||
      path.basename(input.resourcesPath) !== "Resources" ||
      !appRoot.endsWith(".app")
    )
      return fail("helper_invalid");
    await noSymlinkComponents(input.resourcesPath, true);
    const helper = path.join(
      contents,
      `Frameworks/${expected.productName} Helper.app/Contents/MacOS/${expected.productName} Helper`,
    );
    const framework = path.join(
      contents,
      "Frameworks/Electron Framework.framework/Versions/A/Electron Framework",
    );
    if (input.nodeExecPath !== helper) return fail("helper_invalid");
    await noSymlinkComponents(helper);
    await noSymlinkComponents(framework);
    const root = path.join(input.resourcesPath, "rea"),
      manifestPath = path.join(root, "runtime-manifest.json");
    phase = "bundle_missing";
    await noSymlinkComponents(root, true);
    phase = "manifest_invalid";
    const manifestBytes = await readStable(manifestPath, LIMITS.manifestBytes),
      manifestDigest = sha(manifestBytes),
      manifest = parseManifest(manifestBytes);
    phase = "resource_mismatch";
    if (!manifestMatchesContext(manifest, expected, contents, helper)) return fail(phase);
    verifyOwnedSubtrees(await inspectPackagedReaInventory(root, manifest), expected);
    if (
      (await hashStable(helper, 268435456)) !== manifest.helper.sha256 ||
      (await hashStable(framework, 536870912)) !== manifest.framework.sha256
    )
      return fail("helper_invalid");
    if (!attestation) return fail("signature_unverified");
    phase = "signature_invalid";
    const result = await attestation.verifySignatures({
      appRoot,
      manifestSha256: manifestDigest,
      helperPath: helper,
      frameworkPath: framework,
      nativePaths: manifest.native.map((item) => path.join(root, item.path)),
      expectedTeamId: expected.teamId,
      policy: "rea-native-minimal-v1",
      manifest,
    });
    if (!result.verified)
      return fail(result.reason === "unavailable" ? "signature_unverified" : "signature_invalid");
    if (
      result.manifestSha256 !== manifestDigest ||
      result.teamId !== expected.teamId ||
      sha(await readStable(manifestPath, LIMITS.manifestBytes)) !== manifestDigest
    )
      return fail("signature_invalid");
    // Seal only after attestation. Consumers recheck resources before acquisition;
    // this observed fence cannot make mutable same-user files atomic.
    const runtime = Object.freeze({}) as ValidatedRuntime;
    validated.set(runtime, { manifestDigest, manifest, root, helper, framework });
    return { state: "configured", runtime };
  } catch {
    return fail(phase);
  }
}
export function describeRuntime(runtime: ValidatedRuntime): Readonly<{
  version: "6.5.0";
  platform: "darwin-arm64";
  resourceDigest: string;
  adapterVersion: "owned-static-v1";
}> {
  const data = validated.get(runtime);
  if (!data) throw new Error("Invalid REA runtime capability");
  return Object.freeze({
    version: "6.5.0",
    platform: "darwin-arm64",
    resourceDigest: data.manifestDigest,
    adapterVersion: "owned-static-v1",
  });
}
