"use strict";

const { execFile } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const {
  resolvePackagedMacAppPath,
  resolvePackagedResourcesDir,
} = require("./packaged-app-path.cjs");

const ARCHITECTURES = { 0: "ia32", 1: "x64", 2: "armv7l", 3: "arm64" };
const NATIVE_RELATIVE = "node_modules/better-sqlite3/build/Release/better_sqlite3.node";
const RECEIPT_NAME = "openfactory-native-runtime.v1.json";
const SIGNED_RECEIPT_NAME = "openfactory-native-runtime.signed.v1.json";
const execFileAsync = promisify(execFile);

function targetElectronVersion(context) {
  const version = context?.packager?.info?.framework?.version;
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(version)) {
    throw new Error("OpenWiki native rebuild requires the exact target Electron version");
  }
  return version;
}

function packagedExecutable(context, platform, appPath) {
  const name =
    context?.packager?.config?.executableName ?? context?.packager?.appInfo?.productFilename;
  if (typeof name !== "string" || !name.trim() || path.basename(name) !== name) {
    throw new Error("OpenWiki native rebuild requires the packaged executable name");
  }
  if (platform === "darwin") return path.join(appPath, "Contents", "MacOS", name);
  if (platform === "win32") return path.join(appPath, `${name}.exe`);
  return path.join(appPath, name);
}

function resolveBundledOpenWikiNativeTarget(context, hostPlatform = process.platform) {
  const platform = context?.electronPlatformName;
  if (!["darwin", "linux", "win32"].includes(platform) || platform !== hostPlatform) {
    throw new Error("OpenWiki native source rebuild does not support cross-platform packaging");
  }
  const arch = Object.hasOwn(ARCHITECTURES, context.arch) ? ARCHITECTURES[context.arch] : undefined;
  if (!arch)
    throw new Error(
      "OpenWiki native rebuild requires an explicit non-universal target architecture",
    );
  const electronVersion = targetElectronVersion(context);
  const resourcesDir = resolvePackagedResourcesDir(context);
  if (!path.isAbsolute(resourcesDir)) throw new Error("OpenWiki native resources must be absolute");
  const appPath = platform === "darwin" ? resolvePackagedMacAppPath(context) : context.appOutDir;
  const executable = packagedExecutable(context, platform, appPath);
  const wikiRoot = path.join(resourcesDir, "openwiki");
  return {
    platform,
    appPath,
    arch,
    electronVersion,
    executable,
    fusePath: platform === "darwin" ? appPath : executable,
    wikiRoot,
    nativePath: path.join(wikiRoot, NATIVE_RELATIVE),
  };
}

async function realRebuild(options) {
  const { rebuild } = await import("@electron/rebuild");
  await rebuild(options);
}

async function realFuse(target) {
  const { getCurrentFuseWire } = require("@electron/fuses");
  return getCurrentFuseWire(target.fusePath);
}

async function regularFile(file) {
  const info = await fs.lstat(file);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error(`Unsafe runtime file: ${file}`);
}

function contained(root, file) {
  return file.startsWith(`${root}${path.sep}`);
}

async function resolvePristineElectronRuntime(
  target,
  packageRoot = path.dirname(require.resolve("electron/package.json")),
) {
  const metadata = JSON.parse(await fs.readFile(path.join(packageRoot, "package.json"), "utf8"));
  if (metadata.version !== target.electronVersion)
    throw new Error("Pristine Electron version does not match packaging target");
  const relative = (await fs.readFile(path.join(packageRoot, "path.txt"), "utf8")).trim();
  if (!relative || path.isAbsolute(relative) || relative.split(/[\\/]/).includes(".."))
    throw new Error("Pristine Electron path.txt must name a contained relative executable");
  const dist = await fs.realpath(path.join(packageRoot, "dist"));
  const executable = await fs.realpath(path.join(dist, relative));
  if (!contained(dist, executable)) throw new Error("Pristine Electron executable escapes dist");
  await regularFile(executable);
  let fusePath = executable;
  let frameworkPath;
  if (target.platform === "darwin") {
    if (relative !== "Electron.app/Contents/MacOS/Electron")
      throw new Error("Pristine macOS Electron executable identity is invalid");
    fusePath = path.join(dist, "Electron.app");
    frameworkPath = await fs.realpath(
      path.join(fusePath, "Contents/Frameworks/Electron Framework.framework/Electron Framework"),
    );
    if (!contained(dist, frameworkPath))
      throw new Error("Pristine Electron framework escapes dist");
    await regularFile(frameworkPath);
  }
  return {
    executable,
    fusePath,
    frameworkPath,
    electronVersion: metadata.version,
    executableRelativePath: relative,
  };
}

async function realVerifyVendorSignature(runtime, target) {
  if (target.platform !== "darwin") return;
  // Vendor Electron is linker-signed without sealed resources. Only this ABI
  // probe uses code-page verification; the final package requires full sealing.
  for (const file of [runtime.executable, runtime.frameworkPath]) {
    await execFileAsync("/usr/bin/codesign", ["--verify", "--strict", "--ignore-resources", file], {
      timeout: 15_000,
    });
  }
}

async function realVerifySignedSignature(target) {
  if (target.platform !== "darwin")
    throw new Error("Signed OpenWiki runtime verification currently requires macOS");
  await execFileAsync("/usr/bin/codesign", ["--verify", "--deep", "--strict", target.appPath], {
    timeout: 30_000,
  });
  await execFileAsync("/usr/bin/codesign", ["--verify", "--strict", target.nativePath], {
    timeout: 15_000,
  });
}

// Deliberately imports only the packaged SQLite dependency, not OpenWiki's
// credential/connector/telemetry entrypoint. This is native boundary proof only.
const SQL_PROBE = String.raw`const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');const {createRequire}=require('node:module');const root=fs.realpathSync(process.argv[1]);assert.equal(process.versions.electron,process.argv[2]);assert.equal(process.arch,process.argv[3]);assert.equal(process.platform,process.argv[4]);const load=createRequire(path.join(root,'package.json'));const native=fs.realpathSync(load.resolve('better-sqlite3/build/Release/better_sqlite3.node'));assert.ok(native.startsWith(root+path.sep));const options={timeout:2000};if(process.argv[5]){assert.ok(path.isAbsolute(process.argv[5]));options.nativeBinding=fs.realpathSync(process.argv[5]);}const Database=load('better-sqlite3');let db;let result;try{db=new Database(':memory:',options);db.pragma('temp_store=MEMORY');db.exec('CREATE TABLE audit_probe(id INTEGER PRIMARY KEY,marker TEXT NOT NULL)');db.prepare('INSERT INTO audit_probe(id,marker) VALUES (?,?)').run(1,'packaged-openwiki-native');assert.deepEqual(db.prepare('SELECT id,marker FROM audit_probe').get(),{id:1,marker:'packaged-openwiki-native'});result={runtime:{electron:process.versions.electron,node:process.versions.node,modules:process.versions.modules,arch:process.arch,platform:process.platform},sqliteVersion:db.prepare('SELECT sqlite_version() AS version').get().version,sqlPassed:true};}finally{if(db){db.close();if(result)result.closed=!db.open;}}console.log(JSON.stringify(result));`;

async function realProbe(target, runtime = target, options) {
  const args = [
    "-e",
    SQL_PROBE,
    target.wikiRoot,
    target.electronVersion,
    target.arch,
    target.platform,
  ];
  if (options?.nativeBinding) args.push(options.nativeBinding);
  // macOS can additionally enforce the no-network/no-write boundary. Other
  // targets execute the same :memory:-only dependency probe on native CI hosts.
  const command = target.platform === "darwin" ? "/usr/bin/sandbox-exec" : runtime.executable;
  const commandArgs =
    target.platform === "darwin"
      ? [
          "-p",
          "(version 1) (allow default) (deny network*) (deny file-write*)",
          runtime.executable,
          ...args,
        ]
      : args;
  const { stdout } = await execFileAsync(command, commandArgs, {
    cwd: target.wikiRoot,
    env: {
      ELECTRON_RUN_AS_NODE: "1",
      OPENWIKI_TELEMETRY_DISABLED: "1",
      DO_NOT_TRACK: "1",
      LANGSMITH_TRACING: "false",
      LANGCHAIN_TRACING_V2: "false",
    },
    timeout: 15_000,
    killSignal: "SIGKILL",
    maxBuffer: 128 * 1024,
  });
  return JSON.parse(stdout.trim());
}

/** Explicit ports isolate build orchestration tests; filesystem data stays real. */
const REAL_PORTS = {
  hostPlatform: process.platform,
  rebuild: realRebuild,
  pristineRuntime: resolvePristineElectronRuntime,
  verifyVendorSignature: realVerifyVendorSignature,
  verifySignedSignature: realVerifySignedSignature,
  removeFixture: (directory) => fs.rm(directory, { recursive: true }),
  fuse: realFuse,
  probe: realProbe,
};

async function fileTree(root) {
  const entries = new Map();
  try {
    const info = await fs.lstat(root);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error("OpenWiki native build must be a real directory");
  } catch (error) {
    if (error.code === "ENOENT") return entries;
    throw error;
  }
  async function visit(directory, prefix) {
    for (const name of (await fs.readdir(directory)).sort()) {
      const relative = prefix ? `${prefix}/${name}` : name;
      const full = path.join(root, relative);
      const info = await fs.lstat(full);
      if (info.isDirectory()) {
        entries.set(relative, { directory: true });
        await visit(full, relative);
      } else if (info.isFile())
        entries.set(relative, { bytes: await fs.readFile(full), mode: info.mode });
      else if (info.isSymbolicLink()) entries.set(relative, { link: await fs.readlink(full) });
      else throw new Error(`Unexpected OpenWiki native build file: ${relative}`);
    }
  }
  await visit(root, "");
  return entries;
}

async function restoreBuildInputs(buildRoot, before, nativePath) {
  const after = await fileTree(buildRoot);
  for (const [relative, entry] of after) {
    const full = path.join(buildRoot, relative);
    // A compiler may replace an old directory with a Python/build symlink.
    // Unlink first so restoring saved inputs never follows it outside ownership.
    if (entry.link !== undefined) {
      await fs.unlink(full);
      continue;
    }
    if (!entry.directory && full !== nativePath && !before.has(relative)) await fs.unlink(full);
  }
  for (const [relative, previous] of before) {
    const full = path.join(buildRoot, relative);
    if (full === nativePath) continue;
    if (previous.directory) {
      await fs.mkdir(full, { recursive: true });
      continue;
    }
    await fs.mkdir(path.dirname(full), { recursive: true });
    if (previous.link !== undefined) {
      throw new Error("OpenWiki native build inputs must not contain symlinks");
    }
    await fs.writeFile(full, previous.bytes, { mode: previous.mode });
  }
  async function removeEmptyNewDirectories(directory) {
    for (const name of await fs.readdir(directory)) {
      const full = path.join(directory, name);
      if ((await fs.lstat(full)).isDirectory()) {
        await removeEmptyNewDirectories(full);
        if (
          !before.has(path.relative(buildRoot, full).split(path.sep).join("/")) &&
          (await fs.readdir(full)).length === 0
        )
          await fs.rmdir(full);
      }
    }
  }
  await removeEmptyNewDirectories(buildRoot);
}

function assertVerifiedRuntime(target, probe) {
  if (
    probe?.sqlPassed !== true ||
    probe.closed !== true ||
    probe.runtime?.electron !== target.electronVersion ||
    probe.runtime?.arch !== target.arch ||
    probe.runtime?.platform !== target.platform ||
    !probe.runtime?.modules ||
    !probe.runtime?.node ||
    typeof probe.sqliteVersion !== "string"
  )
    throw new Error("Packaged OpenWiki SQLite runtime verification failed");
}

async function sha256(file) {
  return createHash("sha256")
    .update(await fs.readFile(file))
    .digest("hex");
}

function equalFields(left, right, fields) {
  return fields.every((key) => left?.[key] === right?.[key]);
}

async function requireRunAsNode(runtime, ports) {
  const wire = await ports.fuse(runtime);
  if (wire.version !== "1" || wire[0] !== 49)
    throw new Error("OpenWiki native probe requires an enabled RunAsNode fuse");
}

async function probeCopiedAddon(target, runtime, ports) {
  // Loading a newly built addon inside an unfinished .app can wait in dyld's
  // image validation. This private identical copy proves ABI only; afterSign
  // deliberately uses the sealed package's normal binding lookup instead.
  const ownedDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "openfactory-native-abi-"));
  const copiedNative = path.join(ownedDirectory, "better_sqlite3.node");
  try {
    await fs.copyFile(target.nativePath, copiedNative, fs.constants.COPYFILE_EXCL);
    const sourceSha256 = await sha256(target.nativePath);
    if ((await sha256(copiedNative)) !== sourceSha256)
      throw new Error("Native ABI fixture is not byte-identical to the packaged addon");
    const probe = await ports.probe(target, runtime, { nativeBinding: copiedNative });
    if (
      (await sha256(copiedNative)) !== sourceSha256 ||
      (await sha256(target.nativePath)) !== sourceSha256
    )
      throw new Error("Native ABI probe modified source or copied addon bytes");
    return probe;
  } finally {
    await ports.removeFixture(ownedDirectory);
  }
}

async function rebuildAndVerifyBundledOpenWiki(context, ports = REAL_PORTS) {
  const target = resolveBundledOpenWikiNativeTarget(context, ports.hostPlatform);
  const moduleRoot = path.join(target.wikiRoot, "node_modules", "better-sqlite3");
  for (const directory of [
    target.wikiRoot,
    path.join(target.wikiRoot, "node_modules"),
    moduleRoot,
  ]) {
    const info = await fs.lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error("OpenWiki native destination must be a real directory");
  }
  const wiki = JSON.parse(
    await fs.readFile(path.join(target.wikiRoot, "node_modules/openwiki/package.json"), "utf8"),
  );
  const declared = JSON.parse(
    await fs.readFile(path.join(target.wikiRoot, "package.json"), "utf8"),
  );
  if (wiki.version !== declared.dependencies?.openwiki)
    throw new Error("OpenWiki runtime does not match its stage pin");
  const sqlite = JSON.parse(await fs.readFile(path.join(moduleRoot, "package.json"), "utf8"));
  const buildRoot = path.join(moduleRoot, "build");
  const before = await fileTree(buildRoot);
  if ([...before.values()].some((value) => value.link !== undefined))
    throw new Error("OpenWiki native build inputs must not contain symlinks");
  await ports.rebuild({
    buildPath: target.wikiRoot,
    projectRootPath: target.wikiRoot,
    electronVersion: target.electronVersion,
    platform: target.platform,
    arch: target.arch,
    onlyModules: ["better-sqlite3"],
    force: true,
    buildFromSource: true,
    mode: "sequential",
    useCache: false,
    disablePreGypCopy: true,
  });
  for (const directory of [buildRoot, path.dirname(target.nativePath)]) {
    const info = await fs.lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error("Target OpenWiki SQLite build must be a real directory");
  }
  const nativeInfo = await fs.lstat(target.nativePath);
  if (!nativeInfo.isFile() || nativeInfo.isSymbolicLink())
    throw new Error("Target OpenWiki SQLite addon is missing or unsafe");
  await restoreBuildInputs(buildRoot, before, target.nativePath);
  const runtime = await ports.pristineRuntime(target);
  await requireRunAsNode(runtime, ports);
  await ports.verifyVendorSignature(runtime, target);
  const executableSha256 = await sha256(runtime.executable);
  const frameworkSha256 = runtime.frameworkPath ? await sha256(runtime.frameworkPath) : undefined;
  const nativeSha256 = await sha256(target.nativePath);
  const probe = await probeCopiedAddon(target, runtime, ports);
  assertVerifiedRuntime(target, probe);
  if (
    (await sha256(runtime.executable)) !== executableSha256 ||
    (runtime.frameworkPath && (await sha256(runtime.frameworkPath)) !== frameworkSha256) ||
    (await sha256(target.nativePath)) !== nativeSha256
  )
    throw new Error("Native ABI probe modified its runtime or addon");
  const nativeBytes = await fs.readFile(target.nativePath);
  const tool = JSON.parse(
    await fs.readFile(
      path.join(path.dirname(require.resolve("@electron/rebuild")), "..", "package.json"),
      "utf8",
    ),
  );
  const receipt = {
    schemaVersion: 1,
    phase: "target_abi_pristine_electron",
    nativeSource: { kind: "byte-identical-addon-copy", sha256: nativeSha256 },
    runtimeSource: {
      kind: "installed_pristine_electron",
      electronVersion: runtime.electronVersion,
      executableRelativePath: runtime.executableRelativePath,
      executableSha256,
      frameworkSha256,
      signatureScope:
        target.platform === "darwin" ? "code-pages-only" : "not-applicable-on-this-platform",
      runAsNode: true,
    },
    rebuildToolVersion: tool.version,
    openwikiVersion: wiki.version,
    betterSqlite3Version: sqlite.version,
    target: {
      electronVersion: target.electronVersion,
      platform: target.platform,
      arch: target.arch,
    },
    runtime: probe.runtime,
    native: {
      relativePath: NATIVE_RELATIVE,
      bytes: nativeBytes.length,
      preSignSha256: createHash("sha256").update(nativeBytes).digest("hex"),
    },
    probe: { sqlPassed: true, closed: true, sqliteVersion: probe.sqliteVersion },
    scope:
      "Target ABI verified using pristine Electron and a byte-identical addon copy before signing; not default package binding lookup, exact packaged runtime, or full OpenWiki workflow proof.",
  };
  await fs.writeFile(
    path.join(target.wikiRoot, RECEIPT_NAME),
    `${JSON.stringify(receipt, null, 2)}\n`,
  );
  return receipt;
}

function validPristineSource(source, target) {
  const expected = {
    kind: "installed_pristine_electron",
    electronVersion: target.electronVersion,
    signatureScope: "code-pages-only",
    runAsNode: true,
    executableRelativePath: "Electron.app/Contents/MacOS/Electron",
  };
  const hashPattern = /^[a-f0-9]{64}$/;
  return (
    equalFields(source, expected, Object.keys(expected)) &&
    hashPattern.test(source.executableSha256) &&
    hashPattern.test(source.frameworkSha256)
  );
}

function assertPreSignProvenance(preSign, expectedTarget) {
  const hashPattern = /^[a-f0-9]{64}$/;
  if (
    preSign.schemaVersion !== 1 ||
    preSign.phase !== "target_abi_pristine_electron" ||
    !validPristineSource(preSign.runtimeSource, expectedTarget) ||
    preSign.nativeSource?.kind !== "byte-identical-addon-copy" ||
    preSign.nativeSource.sha256 !== preSign.native?.preSignSha256 ||
    !equalFields(preSign.target, expectedTarget, ["electronVersion", "platform", "arch"]) ||
    preSign.native?.relativePath !== NATIVE_RELATIVE ||
    !hashPattern.test(preSign.native.preSignSha256) ||
    !Number.isSafeInteger(preSign.native.bytes) ||
    preSign.native.bytes <= 0 ||
    preSign.probe?.sqlPassed !== true ||
    preSign.probe.closed !== true
  )
    throw new Error("Missing or invalid pre-sign native ABI provenance");
  assertVerifiedRuntime(expectedTarget, { ...preSign.probe, runtime: preSign.runtime });
}

async function verifySignedBundledOpenWiki(context, ports = REAL_PORTS) {
  const target = resolveBundledOpenWikiNativeTarget(context, ports.hostPlatform);
  if (target.platform !== "darwin")
    throw new Error("Signed OpenWiki runtime verification currently requires macOS");
  const receiptPath = path.join(target.wikiRoot, RECEIPT_NAME);
  for (const file of [receiptPath, target.executable, target.nativePath]) await regularFile(file);
  const preSignBytes = await fs.readFile(receiptPath);
  const preSign = JSON.parse(preSignBytes.toString("utf8"));
  const expectedTarget = {
    electronVersion: target.electronVersion,
    platform: target.platform,
    arch: target.arch,
  };
  assertPreSignProvenance(preSign, expectedTarget);
  await ports.verifySignedSignature(target);
  await requireRunAsNode(target, ports);
  const before = {
    receipt: await sha256(receiptPath),
    executable: await sha256(target.executable),
    native: await sha256(target.nativePath),
  };
  if (before.receipt !== createHash("sha256").update(preSignBytes).digest("hex"))
    throw new Error("Pre-sign native ABI evidence changed during signature verification");
  const probe = await ports.probe(target, target);
  assertVerifiedRuntime(target, probe);
  if (
    !equalFields(probe.runtime, preSign.runtime, [
      "electron",
      "node",
      "modules",
      "arch",
      "platform",
    ]) ||
    probe.sqliteVersion !== preSign.probe.sqliteVersion
  )
    throw new Error("Signed runtime does not match pre-sign native ABI evidence");
  if (
    (await sha256(receiptPath)) !== before.receipt ||
    (await sha256(target.executable)) !== before.executable ||
    (await sha256(target.nativePath)) !== before.native
  )
    throw new Error("Signed OpenWiki probe modified sealed package bytes");
  const receipt = {
    schemaVersion: 1,
    phase: "signed_packaged_electron",
    target: expectedTarget,
    runtimeSource: {
      kind: "exact_packaged_electron",
      executableRelativePath: path
        .relative(target.appPath, target.executable)
        .split(path.sep)
        .join("/"),
      executableSha256: before.executable,
    },
    runtime: probe.runtime,
    signature: { scope: "strict-deep-app-and-native", verified: true },
    runAsNode: true,
    preSignReceiptSha256: before.receipt,
    native: {
      relativePath: NATIVE_RELATIVE,
      bytes: (await fs.stat(target.nativePath)).size,
      signedSha256: before.native,
    },
    probe: { sqlPassed: true, closed: true, sqliteVersion: probe.sqliteVersion },
    scope: "Exact signed packaged runtime SQLite boundary. Not full OpenWiki workflow proof.",
  };
  await fs.writeFile(
    path.join(context.appOutDir, SIGNED_RECEIPT_NAME),
    `${JSON.stringify(receipt, null, 2)}\n`,
    { flag: "wx" },
  );
  return receipt;
}

module.exports = {
  rebuildAndVerifyBundledOpenWiki,
  resolveBundledOpenWikiNativeTarget,
  resolvePristineElectronRuntime,
  verifySignedBundledOpenWiki,
};
