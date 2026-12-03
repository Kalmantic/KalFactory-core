"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const {
  rebuildAndVerifyBundledOpenWiki,
  resolveBundledOpenWikiNativeTarget,
  resolvePristineElectronRuntime,
  verifySignedBundledOpenWiki,
} = require("./bundled-openwiki-native.cjs");

function context(appOutDir, platform = "darwin", arch = 3) {
  return {
    appOutDir,
    electronPlatformName: platform,
    arch,
    packager: {
      appInfo: { productFilename: "Example Factory" },
      config: { executableName: "example-factory" },
      info: { framework: { version: "41.2.0" } },
    },
  };
}

test("derives exact target paths/version without substituting the host architecture", () => {
  const target = resolveBundledOpenWikiNativeTarget(context("/tmp/native-pack"), "darwin");
  assert.equal(target.arch, "arm64");
  assert.equal(target.electronVersion, "41.2.0");
  assert.equal(
    target.executable,
    "/tmp/native-pack/Example Factory.app/Contents/MacOS/example-factory",
  );
  assert.equal(target.wikiRoot, "/tmp/native-pack/Example Factory.app/Contents/Resources/openwiki");
  assert.equal(
    resolveBundledOpenWikiNativeTarget(context("/tmp/native-pack", "linux", 1), "linux").executable,
    "/tmp/native-pack/example-factory",
  );
  assert.equal(
    resolveBundledOpenWikiNativeTarget(context("/tmp/native-pack", "win32", 0), "win32").executable,
    "/tmp/native-pack/example-factory.exe",
  );
});

test("rejects missing/unknown/universal targets and foreign-platform source compilation", () => {
  assert.throws(
    () => resolveBundledOpenWikiNativeTarget(context("/tmp/native-pack", "linux"), "darwin"),
    /cross-platform/,
  );
  for (const arch of [undefined, 4, 99]) {
    const input = context("/tmp/native-pack");
    input.arch = arch;
    assert.throws(() => resolveBundledOpenWikiNativeTarget(input, "darwin"), /architecture/);
  }
  const missingVersion = context("/tmp/native-pack");
  delete missingVersion.packager.info.framework.version;
  assert.throws(
    () => resolveBundledOpenWikiNativeTarget(missingVersion, "darwin"),
    /Electron version/,
  );
});

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "openwiki-native-pack-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const input = context(root);
  const target = resolveBundledOpenWikiNativeTarget(input, "darwin");
  const vendorRoot = path.join(root, "vendor");
  const vendorExecutable = path.join(vendorRoot, "Electron.app/Contents/MacOS/Electron");
  const vendorFramework = path.join(
    vendorRoot,
    "Electron.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework",
  );
  for (const file of [vendorExecutable, vendorFramework]) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "pristine vendor runtime");
  }
  const pristine = {
    executable: vendorExecutable,
    fusePath: path.join(vendorRoot, "Electron.app"),
    frameworkPath: vendorFramework,
    electronVersion: "41.2.0",
    executableRelativePath: "Electron.app/Contents/MacOS/Electron",
  };
  await fs.mkdir(path.join(target.wikiRoot, "node_modules/openwiki"), { recursive: true });
  await fs.mkdir(path.join(target.wikiRoot, "node_modules/better-sqlite3/build/Release"), {
    recursive: true,
  });
  await fs.writeFile(
    path.join(target.wikiRoot, "package.json"),
    JSON.stringify({ dependencies: { openwiki: "0.3.3" } }),
  );
  await fs.writeFile(
    path.join(target.wikiRoot, "node_modules/openwiki/package.json"),
    JSON.stringify({ version: "0.3.3" }),
  );
  await fs.writeFile(
    path.join(target.wikiRoot, "node_modules/better-sqlite3/package.json"),
    JSON.stringify({ version: "12.11.1" }),
  );
  await fs.writeFile(
    path.join(target.wikiRoot, "node_modules/better-sqlite3/LICENSE"),
    "keep license\n",
  );
  await fs.writeFile(
    path.join(target.wikiRoot, "node_modules/better-sqlite3/build/retained.txt"),
    "keep prior file\n",
  );
  await fs.mkdir(path.join(target.wikiRoot, "node_modules/better-sqlite3/build/retained-empty"));
  await fs.writeFile(target.nativePath, "host ABI addon");
  await fs.mkdir(path.dirname(target.executable), { recursive: true });
  await fs.writeFile(target.executable, "packaged executable");
  const calls = [];
  const ports = {
    hostPlatform: "darwin",
    async pristineRuntime() {
      return pristine;
    },
    async verifyVendorSignature() {},
    async removeFixture(directory) {
      await fs.rm(directory, { recursive: true });
    },
    async verifySignedSignature(destination) {
      assert.equal(destination.executable, target.executable);
      calls.push({ operation: "signed-signature" });
    },
    async rebuild(options) {
      calls.push({ operation: "rebuild", options });
      await fs.writeFile(target.nativePath, "target ABI addon");
      await fs.mkdir(path.join(target.wikiRoot, "node_modules/better-sqlite3/build/obj"));
      await fs.writeFile(
        path.join(target.wikiRoot, "node_modules/better-sqlite3/build/obj/intermediate.o"),
        "new compiler output",
      );
      await fs.writeFile(
        path.join(target.wikiRoot, "node_modules/better-sqlite3/build/retained.txt"),
        "compiler rewrote old file",
      );
      await fs.symlink(
        path.dirname(process.execPath),
        path.join(target.wikiRoot, "node_modules/better-sqlite3/build/python"),
        process.platform === "win32" ? "junction" : "dir",
      );
    },
    async fuse() {
      calls.push({ operation: "fuse" });
      return { version: "1", 0: 49 };
    },
    async probe() {
      calls.push({ operation: "probe" });
      return {
        runtime: {
          electron: "41.2.0",
          node: "24.14.0",
          modules: "145",
          arch: "arm64",
          platform: "darwin",
        },
        sqliteVersion: "3.51.2",
        sqlPassed: true,
        closed: true,
      };
    },
  };
  return { input, target, pristine, ports, calls };
}

test("pre-sign SQL uses pristine Electron without launching the unfinished packaged app", async (t) => {
  const { input, target, pristine, ports } = await fixture(t);
  let execution;
  const probe = ports.probe;
  ports.probe = async (destination, runtime) => {
    execution = { destination, runtime };
    return probe();
  };
  const receipt = await rebuildAndVerifyBundledOpenWiki(input, ports);
  assert.equal(execution.destination.executable, target.executable);
  assert.equal(execution.runtime.executable, pristine.executable);
  assert.notEqual(execution.runtime.executable, target.executable);
  assert.equal(receipt.phase, "target_abi_pristine_electron");
  assert.equal(receipt.runtimeSource.kind, "installed_pristine_electron");
});

test("pre-sign ABI probe receives a byte-identical addon outside the app and removes only its owned fixture", async (t) => {
  const { input, target, ports } = await fixture(t);
  let copiedNative;
  const probe = ports.probe;
  ports.probe = async (destination, runtime, options) => {
    copiedNative = options.nativeBinding;
    assert.notEqual(copiedNative, target.nativePath);
    assert.equal(copiedNative.startsWith(`${target.appPath}${path.sep}`), false);
    assert.deepEqual(await fs.readFile(copiedNative), await fs.readFile(target.nativePath));
    assert.equal((await fs.stat(path.dirname(copiedNative))).mode & 0o777, 0o700);
    return probe(destination, runtime);
  };
  const receipt = await rebuildAndVerifyBundledOpenWiki(input, ports);
  assert.deepEqual(receipt.nativeSource, {
    kind: "byte-identical-addon-copy",
    sha256: receipt.native.preSignSha256,
  });
  await assert.rejects(fs.lstat(path.dirname(copiedNative)), { code: "ENOENT" });
  assert.equal(JSON.stringify(receipt).includes(copiedNative), false);
});

test("pre-sign probe failure cleans the owned copy and never publishes provenance", async (t) => {
  const { input, target, ports } = await fixture(t);
  let copiedNative;
  ports.probe = async (destination, runtime, options) => {
    copiedNative = options.nativeBinding;
    throw new Error("native SQL failed");
  };
  await assert.rejects(rebuildAndVerifyBundledOpenWiki(input, ports), /native SQL failed/);
  await assert.rejects(fs.lstat(path.dirname(copiedNative)), { code: "ENOENT" });
  await assert.rejects(
    fs.readFile(path.join(target.wikiRoot, "openfactory-native-runtime.v1.json")),
    { code: "ENOENT" },
  );
});

test("pre-sign source or fixture mutation rejects proof and still cleans its owned copy", async (t) => {
  for (const mutation of ["source", "copy"]) {
    const { input, target, ports } = await fixture(t);
    let copiedNative;
    const probe = ports.probe;
    ports.probe = async (destination, runtime, options) => {
      copiedNative = options.nativeBinding;
      await fs.appendFile(
        mutation === "source" ? target.nativePath : copiedNative,
        "unexpected mutation",
      );
      return probe(destination, runtime);
    };
    await assert.rejects(
      rebuildAndVerifyBundledOpenWiki(input, ports),
      /modified source or copied addon/,
    );
    await assert.rejects(fs.lstat(path.dirname(copiedNative)), { code: "ENOENT" });
    await assert.rejects(
      fs.readFile(path.join(target.wikiRoot, "openfactory-native-runtime.v1.json")),
      { code: "ENOENT" },
    );
  }
});

test("pre-sign fixture cleanup failure rejects instead of publishing successful proof", async (t) => {
  const { input, target, ports } = await fixture(t);
  let directory;
  ports.removeFixture = async (ownedDirectory) => {
    directory = ownedDirectory;
    t.after(() => fs.rm(directory, { recursive: true }));
    throw new Error("owned fixture cleanup failed");
  };
  await assert.rejects(
    rebuildAndVerifyBundledOpenWiki(input, ports),
    /owned fixture cleanup failed/,
  );
  assert.equal((await fs.stat(directory)).isDirectory(), true);
  await assert.rejects(
    fs.readFile(path.join(target.wikiRoot, "openfactory-native-runtime.v1.json")),
    { code: "ENOENT" },
  );
});

test("pristine descriptor reads exact version/path.txt and rejects version, traversal and escaping symlinks", async (t) => {
  const { target, input } = await fixture(t);
  const packageRoot = path.join(input.appOutDir, "electron-package");
  const dist = path.join(packageRoot, "dist");
  const relative = "Electron.app/Contents/MacOS/Electron";
  const framework = path.join(
    dist,
    "Electron.app/Contents/Frameworks/Electron Framework.framework/Electron Framework",
  );
  await fs.mkdir(path.dirname(path.join(dist, relative)), { recursive: true });
  await fs.mkdir(path.dirname(framework), { recursive: true });
  await fs.writeFile(path.join(dist, relative), "vendor executable");
  await fs.writeFile(framework, "vendor framework");
  await fs.writeFile(path.join(packageRoot, "package.json"), JSON.stringify({ version: "41.2.0" }));
  await fs.writeFile(path.join(packageRoot, "path.txt"), relative);
  const descriptor = await resolvePristineElectronRuntime(target, packageRoot);
  assert.equal(descriptor.executable, await fs.realpath(path.join(dist, relative)));
  assert.equal(descriptor.frameworkPath, await fs.realpath(framework));
  assert.equal(descriptor.electronVersion, "41.2.0");
  await fs.writeFile(path.join(packageRoot, "package.json"), JSON.stringify({ version: "41.1.0" }));
  await assert.rejects(resolvePristineElectronRuntime(target, packageRoot), /version/);
  await fs.writeFile(path.join(packageRoot, "package.json"), JSON.stringify({ version: "41.2.0" }));
  for (const invalid of ["../outside", "/tmp/outside", ""]) {
    await fs.writeFile(path.join(packageRoot, "path.txt"), invalid);
    await assert.rejects(resolvePristineElectronRuntime(target, packageRoot), /contained relative/);
  }
  await fs.writeFile(path.join(packageRoot, "path.txt"), relative);
  await fs.unlink(path.join(dist, relative));
  await fs.symlink(target.executable, path.join(dist, relative));
  await assert.rejects(resolvePristineElectronRuntime(target, packageRoot), /escapes dist/);
});

test("vendor signature failure prevents pre-sign execution and receipt publication", async (t) => {
  const { input, target, ports, calls } = await fixture(t);
  ports.verifyVendorSignature = async () => {
    throw new Error("vendor code pages invalid");
  };
  await assert.rejects(rebuildAndVerifyBundledOpenWiki(input, ports), /vendor code pages invalid/);
  assert.equal(
    calls.some((entry) => entry.operation === "probe"),
    false,
  );
  await assert.rejects(
    fs.readFile(path.join(target.wikiRoot, "openfactory-native-runtime.v1.json")),
    { code: "ENOENT" },
  );
});

test("after-sign probe uses the exact packaged executable and binds immutable external receipt to sealed evidence", async (t) => {
  const { input, target, ports, calls } = await fixture(t);
  await rebuildAndVerifyBundledOpenWiki(input, ports);
  calls.length = 0;
  // A signing transform legitimately changes addon bytes; signed proof must
  // bind those final bytes instead of requiring pre-sign byte equality.
  await fs.appendFile(target.nativePath, " signing transform");
  const nativeBefore = await fs.readFile(target.nativePath);
  const evidencePath = path.join(target.wikiRoot, "openfactory-native-runtime.v1.json");
  const sealedBefore = await fs.readFile(evidencePath);
  const probe = ports.probe;
  ports.probe = async (destination, runtime, options) => {
    assert.equal(destination.executable, target.executable);
    assert.equal(runtime.executable, target.executable);
    assert.equal(options, undefined);
    return probe();
  };
  const receipt = await verifySignedBundledOpenWiki(input, ports);
  assert.deepEqual(
    calls.map((entry) => entry.operation),
    ["signed-signature", "fuse", "probe"],
  );
  assert.equal(receipt.phase, "signed_packaged_electron");
  assert.equal(receipt.runtimeSource.kind, "exact_packaged_electron");
  assert.equal(receipt.runtimeSource.executableRelativePath, "Contents/MacOS/example-factory");
  assert.deepEqual(receipt.signature, { scope: "strict-deep-app-and-native", verified: true });
  assert.equal(receipt.runAsNode, true);
  const { createHash } = require("node:crypto");
  assert.equal(
    receipt.preSignReceiptSha256,
    createHash("sha256").update(sealedBefore).digest("hex"),
  );
  assert.equal(
    receipt.native.signedSha256,
    createHash("sha256").update(nativeBefore).digest("hex"),
  );
  assert.deepEqual(await fs.readFile(evidencePath), sealedBefore);
  assert.deepEqual(await fs.readFile(target.nativePath), nativeBefore);
  const external = path.join(input.appOutDir, "openfactory-native-runtime.signed.v1.json");
  const recorded = await fs.readFile(external);
  assert.deepEqual(JSON.parse(recorded), receipt);
  await assert.rejects(verifySignedBundledOpenWiki(input, ports), { code: "EEXIST" });
  assert.deepEqual(await fs.readFile(external), recorded);
});

test("after-sign rejects missing or historical pre-sign receipt before signature checks or execution", async (t) => {
  const { input, target, ports, calls } = await fixture(t);
  await assert.rejects(verifySignedBundledOpenWiki(input, ports), { code: "ENOENT" });
  assert.deepEqual(calls, []);
  const receipt = await rebuildAndVerifyBundledOpenWiki(input, ports);
  delete receipt.phase;
  await fs.writeFile(
    path.join(target.wikiRoot, "openfactory-native-runtime.v1.json"),
    JSON.stringify(receipt),
  );
  calls.length = 0;
  await assert.rejects(verifySignedBundledOpenWiki(input, ports), /pre-sign native ABI provenance/);
  assert.deepEqual(calls, []);
});

test("after-sign rejects failed signature before execution, without external success receipt", async (t) => {
  const { input, ports, calls } = await fixture(t);
  await rebuildAndVerifyBundledOpenWiki(input, ports);
  calls.length = 0;
  ports.verifySignedSignature = async () => {
    throw new Error("sealed resource invalid");
  };
  await assert.rejects(verifySignedBundledOpenWiki(input, ports), /sealed resource invalid/);
  assert.deepEqual(calls, []);
  await assert.rejects(
    fs.readFile(path.join(input.appOutDir, "openfactory-native-runtime.signed.v1.json")),
    { code: "ENOENT" },
  );
});

test("after-sign rejects changed sealed bytes or runtime evidence instead of recording success", async (t) => {
  for (const mutation of ["addon", "runtime"]) {
    const { input, target, ports } = await fixture(t);
    await rebuildAndVerifyBundledOpenWiki(input, ports);
    const probe = ports.probe;
    ports.probe = async () => {
      const result = await probe();
      if (mutation === "addon") await fs.appendFile(target.nativePath, "probe mutation");
      else result.runtime.modules = "127";
      return result;
    };
    await assert.rejects(
      verifySignedBundledOpenWiki(input, ports),
      mutation === "addon" ? /modified sealed package/ : /does not match/,
    );
    await assert.rejects(
      fs.readFile(path.join(input.appOutDir, "openfactory-native-runtime.signed.v1.json")),
      { code: "ENOENT" },
    );
  }
});

test("rebuilds only destination SQLite, preserves nonnative files and records verified pre-sign provenance", async (t) => {
  const { input, target, ports, calls } = await fixture(t);
  const receipt = await rebuildAndVerifyBundledOpenWiki(input, ports);
  assert.deepEqual(
    calls.map((c) => c.operation),
    ["rebuild", "fuse", "probe"],
  );
  assert.deepEqual(calls[0].options, {
    buildPath: target.wikiRoot,
    projectRootPath: target.wikiRoot,
    electronVersion: "41.2.0",
    platform: "darwin",
    arch: "arm64",
    onlyModules: ["better-sqlite3"],
    force: true,
    buildFromSource: true,
    mode: "sequential",
    useCache: false,
    disablePreGypCopy: true,
  });
  assert.equal(await fs.readFile(target.nativePath, "utf8"), "target ABI addon");
  assert.equal(
    await fs.readFile(path.join(target.wikiRoot, "node_modules/better-sqlite3/LICENSE"), "utf8"),
    "keep license\n",
  );
  assert.equal(
    await fs.readFile(
      path.join(target.wikiRoot, "node_modules/better-sqlite3/build/retained.txt"),
      "utf8",
    ),
    "keep prior file\n",
  );
  assert.deepEqual(
    await fs.readdir(
      path.join(target.wikiRoot, "node_modules/better-sqlite3/build/retained-empty"),
    ),
    [],
  );
  await assert.rejects(
    fs.lstat(path.join(target.wikiRoot, "node_modules/better-sqlite3/build/obj")),
    { code: "ENOENT" },
  );
  await assert.rejects(
    fs.lstat(path.join(target.wikiRoot, "node_modules/better-sqlite3/build/python")),
    { code: "ENOENT" },
  );
  assert.equal(receipt.schemaVersion, 1);
  assert.equal(receipt.target.electronVersion, "41.2.0");
  assert.equal(receipt.runtime.modules, "145");
  assert.equal(receipt.openwikiVersion, "0.3.3");
  assert.equal(receipt.betterSqlite3Version, "12.11.1");
  assert.equal(receipt.probe.sqlPassed, true);
  assert.match(receipt.native.preSignSha256, /^[a-f0-9]{64}$/);
  assert.equal(
    receipt.native.relativePath,
    "node_modules/better-sqlite3/build/Release/better_sqlite3.node",
  );
  const raw = await fs.readFile(
    path.join(target.wikiRoot, "openfactory-native-runtime.v1.json"),
    "utf8",
  );
  assert.deepEqual(JSON.parse(raw), receipt);
  assert.equal(raw.includes(input.appOutDir), false);
});

test("fails closed on rebuild failure and never probes or records success", async (t) => {
  const { input, target, ports, calls } = await fixture(t);
  ports.rebuild = async () => {
    throw new Error("target compilation failed");
  };
  await assert.rejects(rebuildAndVerifyBundledOpenWiki(input, ports), /target compilation failed/);
  assert.deepEqual(calls, []);
  await assert.rejects(
    fs.readFile(path.join(target.wikiRoot, "openfactory-native-runtime.v1.json")),
    { code: "ENOENT" },
  );
});

test("rejects a symlinked build destination before compilation or probing", async (t) => {
  const { input, target, ports, calls } = await fixture(t);
  const build = path.join(target.wikiRoot, "node_modules/better-sqlite3/build");
  const prior = path.join(target.wikiRoot, "node_modules/better-sqlite3/prior-build");
  await fs.rename(build, prior);
  await fs.symlink(prior, build, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(rebuildAndVerifyBundledOpenWiki(input, ports), /real directory/);
  assert.deepEqual(calls, []);
  assert.equal(
    await fs.readFile(path.join(prior, "Release/better_sqlite3.node"), "utf8"),
    "host ABI addon",
  );
});

test("restoring prior build inputs never follows a compiler-created directory symlink", async (t) => {
  const { input, target, ports } = await fixture(t);
  const moduleRoot = path.join(target.wikiRoot, "node_modules/better-sqlite3");
  const retained = path.join(moduleRoot, "build/prior-folder");
  const outsideBuild = path.join(moduleRoot, "source-fixture");
  await fs.mkdir(retained);
  await fs.mkdir(outsideBuild);
  await fs.writeFile(path.join(retained, "input.txt"), "prior build input\n");
  await fs.writeFile(path.join(outsideBuild, "input.txt"), "do not overwrite source\n");
  const rebuild = ports.rebuild;
  ports.rebuild = async (options) => {
    await rebuild(options);
    await fs.rm(retained, { recursive: true });
    await fs.symlink(outsideBuild, retained, process.platform === "win32" ? "junction" : "dir");
  };
  await rebuildAndVerifyBundledOpenWiki(input, ports);
  assert.equal(
    await fs.readFile(path.join(outsideBuild, "input.txt"), "utf8"),
    "do not overwrite source\n",
  );
  assert.equal(await fs.readFile(path.join(retained, "input.txt"), "utf8"), "prior build input\n");
  assert.equal((await fs.lstat(retained)).isSymbolicLink(), false);
});

test("verifies RunAsNode before any execution, rejecting a disabled fuse", async (t) => {
  const { input, target, ports, calls } = await fixture(t);
  ports.fuse = async () => ({ version: "1", 0: 48 });
  await assert.rejects(rebuildAndVerifyBundledOpenWiki(input, ports), /RunAsNode/);
  assert.deepEqual(
    calls.map((c) => c.operation),
    ["rebuild"],
  );
  await assert.rejects(
    fs.readFile(path.join(target.wikiRoot, "openfactory-native-runtime.v1.json")),
    { code: "ENOENT" },
  );
});

test("fails closed on wrong runtime target or an unsuccessful SQL operation", async (t) => {
  for (const probe of [
    {
      runtime: {
        electron: "41.2.0",
        node: "24.14.0",
        modules: "145",
        arch: "x64",
        platform: "darwin",
      },
      sqlPassed: true,
      closed: true,
    },
    {
      runtime: {
        electron: "41.7.0",
        node: "24.14.0",
        modules: "145",
        arch: "arm64",
        platform: "darwin",
      },
      sqlPassed: true,
      closed: true,
    },
    {
      runtime: {
        electron: "41.2.0",
        node: "24.14.0",
        modules: "145",
        arch: "arm64",
        platform: "darwin",
      },
      sqlPassed: false,
      closed: true,
    },
  ]) {
    const { input, target, ports } = await fixture(t);
    ports.probe = async () => ({ ...probe, sqliteVersion: "3.51.2" });
    await assert.rejects(rebuildAndVerifyBundledOpenWiki(input, ports), /runtime verification/);
    await assert.rejects(
      fs.readFile(path.join(target.wikiRoot, "openfactory-native-runtime.v1.json")),
      { code: "ENOENT" },
    );
  }
});
