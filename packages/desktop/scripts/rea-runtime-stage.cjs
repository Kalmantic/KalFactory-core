// Inert release-plan stager. No compiler, artifact import, signing or process ports.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const baseAPI = require("./rea-bundle.cjs");
const overlayAPI = require("./rea-overlay.cjs");
const { describeBindingBuild } = require("./rea-runtime-binding.cjs");
const { encodeExpectations } = require("../rea-attestation/expectations.mjs");
const { canonicalEntitlements } = require("../rea-attestation/entitlements.mjs");
const { inventoryDigest } = require("../rea-runtime/protocol.mjs");
const HOST = path.resolve(__dirname, "../../..");
const NATIVE = path.join(HOST, "packages/desktop/native/rea");
const RUNNER = path.join(HOST, "packages/desktop/rea-runtime");
const TOOLCHAIN =
  "/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr";
const SDK =
  "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk";
const NATIVE_MODULE = "8e58351e788901ac46e1c5fc82683063b6e67dd9f2ce95ea1a50ce8d853ca138";
const SOURCE_PINS = {
  "ExactOwnedProcessBridge.c": "a45fa50ad1183d62c7addc59575799a37d8b7bdd8712dbbaefe270de611170a9",
  "ExactOwnedProcessBridge.h": "89b3d2de6cede38e9156540d325956e50fc0ab5585fd55cc6d652a2861a1802a",
  "ExactOwnedProcessReader.swift":
    "54213e875276a6e9db512391b0e19cca485fae61c8cc6bddab5bfe569b16c554",
  "group-observer.c": "a17ed838057643b18298035e1ed777be42f0a198a328fd1ae6a356bbcb3c8520",
  "group-policy.c": "85909174aa4d9580851c8909b5eb5269ec98f1adcac14e10e1923bcf94ffeaeb",
  "group-policy.h": "306dc4d82e70959c73701741bfb7ed76154c27368eb9d82bdd5aadefa4d4d72a",
  "entitlements.rea.native.plist":
    "97704a8960b4facceef54397a08fb5d0a456247c3627359215aa2a27df22656c",
};
const sources = new WeakMap(),
  plans = new WeakMap(),
  staged = new WeakMap();
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const canonical = (value) => Buffer.from(JSON.stringify(value));
function ordinal(a, b) {
  if (a.path < b.path) return -1;
  if (a.path > b.path) return 1;
  return 0;
}
function safeText(value) {
  return (
    !value.includes("\\") &&
    [...value].every((ch) => ch.codePointAt(0) >= 32 && ch.codePointAt(0) !== 127)
  );
}
function keys(value, names) {
  assert(value && Object.getPrototypeOf(value) === Object.prototype);
  assert.deepEqual(Object.keys(value).sort(), [...names].sort());
  return value;
}
function freeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}
function digest(value) {
  assert(typeof value === "string" && /^[a-f0-9]{64}$/u.test(value));
  return value;
}
function absolute(value) {
  assert(typeof value === "string" && path.isAbsolute(value) && path.resolve(value) === value);
  assert(safeText(value));
  return value;
}
function relative(value) {
  assert(typeof value === "string" && Buffer.byteLength(value) <= 1024);
  assert(value.length && safeText(value));
  const parts = value.split("/");
  assert(parts.length <= 16 && parts.every((p) => p && p !== "." && p !== ".."));
  return value;
}
function disjoint(a, b) {
  assert(a !== b && !a.startsWith(b + path.sep) && !b.startsWith(a + path.sep));
}
function statView(s) {
  return [s.dev, s.ino, s.mode, s.uid, s.nlink, s.size, s.mtimeMs, s.ctimeMs];
}
function same(a, b) {
  assert.deepEqual(statView(a), statView(b));
}
function chain(directory) {
  absolute(directory);
  let current = path.parse(directory).root;
  for (const name of directory.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, name);
    const stat = fs.lstatSync(current);
    assert(stat.isDirectory() && !stat.isSymbolicLink());
  }
  assert(fs.realpathSync(directory) === directory);
  const stat = fs.lstatSync(directory);
  assert(stat.uid === process.getuid());
  return stat;
}
function fence(s) {
  assert(!s.failure && !s.clock.aborted() && s.clock.now() < s.end);
}
function fail(s, code, uncertain = false) {
  if (!s.failure) {
    if (s.clock.now() >= s.end) s.failure = "deadline";
    else if (s.clock.aborted()) s.failure = "cancelled";
    else s.failure = code;
  }
  s.incomplete ||= uncertain || s.fds.size > 0;
}
// A retained synchronous local transaction joins its own FD even if cancellation
// occurs during IO. No next transaction or result is admitted after that fence.
function read(s, file, cap = 8388608) {
  fence(s);
  absolute(file);
  chain(path.dirname(file));
  const before = fs.lstatSync(file);
  assert(
    before.isFile() &&
      !before.isSymbolicLink() &&
      before.uid === process.getuid() &&
      before.nlink === 1,
  );
  assert(before.size >= 0 && before.size <= cap);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  s.fds.add(fd);
  let result;
  try {
    same(before, fs.fstatSync(fd));
    result = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < result.length) {
      const n = fs.readSync(fd, result, offset, result.length - offset, offset);
      assert(n > 0);
      offset += n;
    }
    assert(fs.readSync(fd, Buffer.alloc(1), 0, 1, offset) === 0);
    same(before, fs.fstatSync(fd));
    same(before, fs.lstatSync(file));
  } finally {
    try {
      fs.closeSync(fd);
      s.fds.delete(fd);
    } catch {
      fail(s, "io", true);
    }
  }
  fence(s);
  return result;
}
function snapshot(s, file, cap) {
  const bytes = read(s, file, cap),
    row = { path: file, bytes: bytes.length, sha256: hash(bytes) };
  s.inputs.push(row);
  return bytes;
}
function json(s, file, cap = 2097152) {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(snapshot(s, file, cap)));
}
function rows(s, root, expected) {
  const admitted = [];
  assert(Array.isArray(expected) && expected.length <= 20000);
  for (const row of expected) {
    keys(row, ["path", "bytes", "sha256"]);
    relative(row.path);
    digest(row.sha256);
    assert(Number.isSafeInteger(row.bytes) && row.bytes >= 0 && row.bytes <= 8388608);
    const bytes = snapshot(s, path.join(root, row.path));
    assert(bytes.length === row.bytes && hash(bytes) === row.sha256);
    admitted.push({ ...row });
  }
  exactTree(root, admitted);
  return admitted;
}
function induced(rowsValue) {
  const dirs = new Set();
  for (const row of rowsValue) {
    let dir = path.posix.dirname(row.path);
    while (dir !== ".") {
      dirs.add(dir);
      dir = path.posix.dirname(dir);
    }
  }
  assert(dirs.size <= 20000);
  return dirs;
}
function exactTree(root, expected) {
  chain(root);
  const files = new Set(expected.map((r) => r.path)),
    dirs = induced(expected),
    seen = new Set();
  function visit(rel) {
    for (const name of fs.readdirSync(path.join(root, rel))) {
      const child = rel ? rel + "/" + name : name;
      relative(child);
      const stat = fs.lstatSync(path.join(root, child));
      assert(!stat.isSymbolicLink() && stat.uid === process.getuid());
      if (stat.isDirectory()) {
        assert(dirs.has(child));
        visit(child);
      } else {
        assert(stat.isFile() && stat.nlink === 1 && files.has(child));
        seen.add(child);
      }
    }
  }
  visit("");
  assert(seen.size === files.size);
}
function rowDigest(list) {
  return hash(canonical([...list].sort(ordinal)));
}
function successCleanup(value) {
  keys(value, ["cleaned"]);
  assert(value.cleaned === true);
}
function nativeSteps(build) {
  const shared = [
    "-target",
    "arm64-apple-macos12.0",
    "-std=c99",
    "-Wall",
    "-Wextra",
    "-Werror",
    "-O2",
    "-isysroot",
    SDK,
  ];
  const env = {
    PATH: "/usr/bin:/bin",
    LANG: "en_US.UTF-8",
    TZ: "UTC",
    TMPDIR: path.join(build, "tmp"),
    SDKROOT: SDK,
    CLANG_MODULE_CACHE_PATH: path.join(build, "module-cache"),
  };
  return [
    {
      kind: "compiler",
      role: "bridge",
      command: path.join(TOOLCHAIN, "bin/clang"),
      args: [
        ...shared,
        "-c",
        path.join(NATIVE, "ExactOwnedProcessBridge.c"),
        "-o",
        path.join(build, "bridge.o"),
      ],
    },
    {
      kind: "compiler",
      role: "observer",
      command: path.join(TOOLCHAIN, "bin/swiftc"),
      args: [
        "-target",
        "arm64-apple-macosx12.0",
        "-sdk",
        SDK,
        "-module-cache-path",
        path.join(build, "module-cache"),
        "-import-objc-header",
        path.join(NATIVE, "ExactOwnedProcessBridge.h"),
        "-parse-as-library",
        path.join(NATIVE, "ExactOwnedProcessReader.swift"),
        path.join(build, "bridge.o"),
        "-lproc",
        "-o",
        path.join(build, "observer"),
      ],
    },
    {
      kind: "compiler",
      role: "group-observer",
      command: path.join(TOOLCHAIN, "bin/clang"),
      args: [
        ...shared,
        path.join(NATIVE, "group-policy.c"),
        path.join(NATIVE, "group-observer.c"),
        "-lproc",
        "-o",
        path.join(build, "group-observer"),
      ],
    },
  ].map((step) => Object.assign(step, { cwd: build, env: { ...env } }));
}
// These are historical harness rows, NOT the seven current native/policy
// source pins. Their paths are metadata only and are never opened here.
function harnessHistory(manifest, receipt) {
  const names = [
    "adapter.test.mjs",
    "contract.mjs",
    "design.json",
    "jsconfig.json",
    "owned-launch.mjs",
    "package.json",
    "run.mjs",
  ];
  assert(Array.isArray(manifest.files) && manifest.files.length === names.length);
  const parent = path.dirname(absolute(manifest.files[0].path));
  for (const [index, row] of manifest.files.entries()) {
    keys(row, ["path", "sha256"]);
    absolute(row.path);
    digest(row.sha256);
    assert(row.path === path.join(parent, names[index]));
  }
  const original = receipt.bindings.find((row) => row.path === manifest.files[4].path);
  if (original) assert(original.sha256 === manifest.files[4].sha256);
}
function nativeBindings(s, receipt, manifest) {
  keys(manifest, [
    "schemaVersion",
    "sourceOnly",
    "controllerExecuted",
    "buildOutputExists",
    "files",
    "checks",
    "hostModule",
    "registryOrigin",
    "nativeSourceReceipt",
  ]);
  assert(
    manifest.schemaVersion === 1 &&
      manifest.sourceOnly === true &&
      manifest.controllerExecuted === false &&
      manifest.buildOutputExists === false,
  );
  assert(Array.isArray(receipt.bindings) && receipt.bindings.length <= 64);
  harnessHistory(manifest, receipt);
  keys(manifest.hostModule, ["path", "sha256"]);
  assert(
    manifest.hostModule.path === path.join(HOST, "packages/desktop/scripts/rea-native-build.cjs") &&
      manifest.hostModule.sha256 === NATIVE_MODULE,
  );
  keys(manifest.nativeSourceReceipt, ["path", "sha256"]);
  absolute(manifest.nativeSourceReceipt.path);
  digest(manifest.nativeSourceReceipt.sha256);
  assert(Array.isArray(receipt.bindings) && receipt.bindings.length <= 64);
  const needed = [
    path.join(HOST, "packages/desktop/scripts/rea-native-build.cjs"),
    ...Object.keys(SOURCE_PINS).map((n) => path.join(NATIVE, n)),
  ];
  for (const file of needed) {
    const expected = receipt.bindings.find((r) => r.path === file),
      pin = file.endsWith("rea-native-build.cjs")
        ? manifest.hostModule
        : { sha256: SOURCE_PINS[path.basename(file)] };
    assert(expected && pin && expected.realpath === file);
    keys(expected, ["path", "realpath", "bytes", "sha256"]);
    const bytes = snapshot(s, file);
    assert(
      expected.bytes === bytes.length &&
        expected.sha256 === hash(bytes) &&
        pin.sha256 === expected.sha256,
    );
    assert(
      expected.sha256 ===
        (file.endsWith("rea-native-build.cjs") ? NATIVE_MODULE : SOURCE_PINS[path.basename(file)]),
    );
  }
}
function metadata(s, receipt, role, index, policy) {
  const plan = receipt.plan,
    artifact = receipt.inspection.artifacts[index];
  const names =
    index === 0
      ? ["ExactOwnedProcessBridge.c", "ExactOwnedProcessBridge.h", "ExactOwnedProcessReader.swift"]
      : ["group-observer.c", "group-policy.c", "group-policy.h"];
  const sourceRows = names.sort().map((name) => {
    const bytes = read(s, path.join(NATIVE, name));
    return { path: name, bytes: bytes.length, sha256: hash(bytes) };
  });
  const map = new Map([
    [NATIVE, "${SOURCE_ROOT}"],
    [plan.buildRoot, "${BUILD_ROOT}"],
    [SDK, "${SDK_ROOT}"],
  ]);
  for (const name of Object.keys(SOURCE_PINS))
    map.set(path.join(NATIVE, name), "${SOURCE_ROOT}/" + name);
  for (const name of ["bridge.o", "observer", "group-observer", "tmp", "module-cache"])
    map.set(path.join(plan.buildRoot, name), "${BUILD_ROOT}/" + name);
  const toolSuffixes = ["bin/clang", "bin/swiftc"];
  const sdkSuffixes = [
    "SDKSettings.json",
    "usr/include/libproc.h",
    "usr/include/sys/proc_info.h",
    "usr/include/unistd.h",
    "usr/include/sys/errno.h",
  ];
  const expectedPaths = [
    ...toolSuffixes.map((p) => path.join(TOOLCHAIN, p)),
    ...sdkSuffixes.map((p) => path.join(SDK, p)),
  ];
  for (const p of expectedPaths)
    map.set(
      p,
      p.startsWith(SDK + "/")
        ? "${SDK_ROOT}" + p.slice(SDK.length)
        : "${TOOLCHAIN_ROOT}" + p.slice(TOOLCHAIN.length),
    );
  map.set(path.join(TOOLCHAIN, "bin/swift-frontend"), "${TOOLCHAIN_ROOT}/bin/swift-frontend");
  const token = (value) => map.get(value) ?? value;
  assert.deepEqual(
    plan.bindings.slice(7).map((r) => r.path),
    expectedPaths,
  );
  const compilerBindings = plan.bindings.slice(7).map((row, i) => {
    keys(row, ["path", "realpath", "bytes", "sha256"]);
    digest(row.sha256);
    assert(
      Number.isSafeInteger(row.bytes) &&
        row.bytes > 0 &&
        row.realpath === (i === 1 ? path.join(TOOLCHAIN, "bin/swift-frontend") : row.path),
    );
    const outer = receipt.bindings.find((r) => r.path === row.path);
    assert.deepEqual(row, outer);
    return {
      path: token(row.path),
      realpath: token(row.realpath),
      bytes: row.bytes,
      sha256: row.sha256,
    };
  });
  const compileSteps = (index === 0 ? plan.steps.slice(0, 2) : plan.steps.slice(2)).map((step) => ({
    kind: step.kind,
    role: step.role,
    command: token(step.command),
    args: step.args.map(token),
    cwd: token(step.cwd),
    env: Object.fromEntries(
      ["PATH", "LANG", "TZ", "TMPDIR", "SDKROOT", "CLANG_MODULE_CACHE_PATH"].map((key) => [
        key,
        token(step.env[key]),
      ]),
    ),
  }));
  const value = {
    schemaVersion: 1,
    kind: "rea-native-build-metadata-v1",
    role,
    architecture: "arm64",
    minimumMacOS: "12.0",
    sdkVersion: plan.sdkVersion,
    sdkQualification: plan.sdkQualification,
    sourceTreeSha256: rowDigest(sourceRows),
    sourcePolicySha256: hash(policy),
    policyCanonicalSha256: canonicalEntitlements(policy).sha256,
    compilerBindings,
    compileSteps,
    artifact: { bytes: artifact.bytes, unsignedSha256: artifact.sha256 },
    inspection: {
      architecture: artifact.architecture,
      minimumMacOS: artifact.minimumMacOS,
      sdkVersion: artifact.sdkVersion,
      dependencies: artifact.dependencies,
      rpaths: artifact.rpaths,
      inspectionStdoutSha256: artifact.inspectionStdoutSha256,
    },
  };
  return {
    role,
    sourceRows,
    sourceTreeSha256: value.sourceTreeSha256,
    buildMetadata: value,
    buildMetadataSha256: hash(canonical(value)),
    binary: { path: artifact.path, bytes: artifact.bytes, unsignedSha256: artifact.sha256 },
  };
}
function nativeArtifacts(s, receipt, input) {
  const artifacts = receipt.inspection.artifacts;
  assert(Array.isArray(artifacts) && artifacts.length === 2 && receipt.build.outputs.length === 2);
  assert(Array.isArray(receipt.inspection.reports) && receipt.inspection.reports.length === 6);
  artifacts.forEach((a, i) => {
    keys(a, [
      "path",
      "realpath",
      "bytes",
      "sha256",
      "architecture",
      "minimumMacOS",
      "sdkVersion",
      "dependencies",
      "rpaths",
      "inspectionStdoutSha256",
    ]);
    const name = i === 0 ? "observer" : "group-observer",
      file = path.join(input.artifactRoot, name);
    assert(
      a.path === file &&
        a.realpath === file &&
        a.architecture === "arm64" &&
        a.minimumMacOS === "12.0" &&
        a.sdkVersion === receipt.plan.sdkVersion,
    );
    const bytes = snapshot(s, file);
    assert(a.bytes === bytes.length && a.sha256 === hash(bytes));
    assert.deepEqual(receipt.build.outputs[i], {
      path: file,
      realpath: file,
      bytes: a.bytes,
      sha256: a.sha256,
    });
    const deps =
      i === 0
        ? [
            { path: "/usr/lib/libSystem.B.dylib", weak: false },
            { path: "/usr/lib/libc++.1.dylib", weak: false },
            { path: "/usr/lib/swift/libswiftCore.dylib", weak: false },
            { path: "/usr/lib/swift/libswiftDarwin.dylib", weak: true },
          ]
        : [{ path: "/usr/lib/libSystem.B.dylib", weak: false }];
    assert.deepEqual(a.dependencies, deps);
    assert.deepEqual(a.rpaths, i === 0 ? ["/usr/lib/swift"] : []);
    assert(Array.isArray(a.inspectionStdoutSha256) && a.inspectionStdoutSha256.length === 3);
    for (const [j, tool] of ["lipo", "vtool", "otool"].entries()) {
      const report = receipt.inspection.reports[i * 3 + j];
      keys(report, ["role", "tool", "stdoutBytes", "stdoutSha256"]);
      assert(
        report.role === name &&
          report.tool === tool &&
          Number.isSafeInteger(report.stdoutBytes) &&
          report.stdoutBytes > 0 &&
          report.stdoutBytes <= 65536,
      );
      assert(digest(report.stdoutSha256) === digest(a.inspectionStdoutSha256[j]));
    }
  });
}
function nativeOriginals(adapter) {
  keys(adapter, [
    "phase",
    "cancelled",
    "attempts",
    "firstFailure",
    "failures",
    "allocationReconciled",
    "resources",
  ]);
  assert(adapter.cancelled === false);
  assert(adapter.allocationReconciled === true && adapter.firstFailure === null);
  assert.deepEqual(adapter.failures, []);
  assert(
    Array.isArray(adapter.resources) &&
      adapter.resources.length === 9 &&
      Array.isArray(adapter.attempts) &&
      adapter.attempts.length === 9,
  );
  adapter.resources.forEach((v, i) => {
    keys(v, [
      "kind",
      "role",
      "commandClass",
      "specSha256",
      "pid",
      "captured",
      "exited",
      "closed",
      "failed",
      "code",
      "signal",
      "stdoutBytes",
      "stderrBytes",
      "stdoutSha256",
      "stdoutEnded",
      "stderrEnded",
      "ioFault",
    ]);
    const roles = [
      "bridge",
      "observer",
      "group-observer",
      "observer",
      "observer",
      "observer",
      "group-observer",
      "group-observer",
      "group-observer",
    ];
    assert(
      v.kind === "control" &&
        v.role === roles[i] &&
        v.commandClass === (i < 3 ? "compiler" : "inspection"),
    );
    digest(v.specSha256);
    assert(Number.isSafeInteger(v.pid) && v.pid > 1 && v.pid <= 2147483647);
    assert(Number.isSafeInteger(v.stdoutBytes) && v.stdoutBytes >= 0 && v.stdoutBytes <= 65536);
    assert(Number.isSafeInteger(v.stderrBytes) && v.stderrBytes >= 0 && v.stderrBytes <= 65536);
    if (v.stdoutSha256 !== null) digest(v.stdoutSha256);
    keys(adapter.attempts[i], ["kind", "stage", "originalReturned"]);
    assert(adapter.attempts[i].kind === "control");
    assert(
      v.captured &&
        v.exited &&
        v.closed &&
        !v.failed &&
        !v.ioFault &&
        v.code === 0 &&
        v.signal === null &&
        v.stdoutEnded &&
        v.stderrEnded,
    );
    assert(adapter.attempts[i].originalReturned === true && adapter.attempts[i].stage === "bound");
  });
}
function historicalResources(resources, count) {
  assert(Array.isArray(resources) && resources.length === count);
  for (const v of resources) {
    keys(v, ["captured", "closed", "failed", "code", "signal"]);
    assert(
      v.captured === true &&
        v.closed === true &&
        v.failed === false &&
        v.code === 0 &&
        v.signal === null,
    );
  }
}
function inspectNative(s, input) {
  keys(input, [
    "receiptPath",
    "expectedReceiptSha256",
    "sourceManifestPath",
    "expectedSourceManifestSha256",
    "artifactRoot",
  ]);
  for (const field of ["receiptPath", "sourceManifestPath", "artifactRoot"]) absolute(input[field]);
  const receiptBytes = snapshot(s, input.receiptPath, 2097152),
    manifestBytes = snapshot(s, input.sourceManifestPath, 2097152);
  assert(
    hash(receiptBytes) === digest(input.expectedReceiptSha256) &&
      hash(manifestBytes) === digest(input.expectedSourceManifestSha256),
  );
  const receipt = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(receiptBytes)),
    manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes));
  keys(receipt, [
    "schemaVersion",
    "sourceOnly",
    "compileOnly",
    "observerExecuted",
    "hostCommit",
    "passed",
    "phase",
    "failures",
    "originalEnd",
    "bindings",
    "sourceManifestSha256",
    "plan",
    "build",
    "inspection",
    "adapter",
    "finalCleanup",
  ]);
  keys(receipt.build, [
    "schemaVersion",
    "compileOnly",
    "observerExecuted",
    "passed",
    "phase",
    "failures",
    "resources",
    "outputs",
    "cleanup",
  ]);
  keys(receipt.inspection, [
    "schemaVersion",
    "observerExecuted",
    "passed",
    "failures",
    "artifacts",
    "reports",
    "resources",
    "cleanup",
  ]);
  assert(
    receipt.schemaVersion === 1 &&
      receipt.passed === true &&
      receipt.sourceOnly === false &&
      receipt.compileOnly === true &&
      receipt.observerExecuted === false,
  );
  assert.deepEqual(receipt.failures, []);
  successCleanup(receipt.finalCleanup);
  for (const field of ["build", "inspection"]) {
    const v = receipt[field];
    assert(v.schemaVersion === 1 && v.passed === true && v.observerExecuted === false);
    assert.deepEqual(v.failures, []);
    successCleanup(v.cleanup);
  }
  assert(receipt.build.compileOnly === true);
  historicalResources(receipt.build.resources, 3);
  historicalResources(receipt.inspection.resources, 9);
  const plan = receipt.plan;
  keys(plan, [
    "schemaVersion",
    "sdkVersion",
    "compileOnly",
    "sourceRoot",
    "buildRoot",
    "architecture",
    "minimumMacOS",
    "sdkQualification",
    "bindings",
    "steps",
  ]);
  assert(
    plan.schemaVersion === 1 &&
      plan.compileOnly === true &&
      plan.architecture === "arm64" &&
      plan.minimumMacOS === "12.0" &&
      plan.sourceRoot === NATIVE &&
      plan.buildRoot === input.artifactRoot,
  );
  assert(
    typeof plan.sdkVersion === "string" &&
      plan.sdkVersion.length <= 32 &&
      /^\d+\.\d+(?:\.\d+)?$/u.test(plan.sdkVersion),
  );
  assert(plan.sdkQualification === "Selected headers and SDKSettings, not a complete SDK hash");
  assert.deepEqual(plan.steps, nativeSteps(input.artifactRoot));
  assert(Array.isArray(plan.bindings) && plan.bindings.length === 14);
  const names = Object.keys(SOURCE_PINS);
  assert.deepEqual(
    plan.bindings.slice(0, 7).map((r) => r.path),
    names.map((n) => path.join(NATIVE, n)),
  );
  for (const row of plan.bindings.slice(0, 7))
    assert.deepEqual(
      row,
      receipt.bindings.find((r) => r.path === row.path),
    );
  nativeBindings(s, receipt, manifest);
  assert(receipt.sourceManifestSha256 === hash(manifestBytes));
  nativeOriginals(receipt.adapter);
  nativeArtifacts(s, receipt, input);
  const policy = read(s, path.join(NATIVE, "entitlements.rea.native.plist"));
  const roles = [
    metadata(s, receipt, "identity", 0, policy),
    metadata(s, receipt, "group", 1, policy),
  ];
  return freeze({
    receiptSha256: hash(receiptBytes),
    nativeBuildModuleSha256: NATIVE_MODULE,
    sourceManifestSha256: hash(manifestBytes),
    sourcePolicySha256: hash(policy),
    policyCanonicalSha256: canonicalEntitlements(policy).sha256,
    roles,
  });
}
function state(clock) {
  keys(clock, ["originalEnd", "now", "wait", "aborted"]);
  assert(Number.isSafeInteger(clock.originalEnd));
  for (const k of ["now", "wait", "aborted"]) assert(typeof clock[k] === "function");
  return {
    clockIdentity: clock,
    clock: {
      now: clock.now.bind(clock),
      wait: clock.wait.bind(clock),
      aborted: clock.aborted.bind(clock),
    },
    end: clock.originalEnd,
    fds: new Set(),
    inputs: [],
    failure: null,
    incomplete: false,
    phase: "admission",
    check: null,
    copied: 0,
    used: false,
  };
}
function snapshotInput(input) {
  keys(input, ["baseRoot", "overlayRoot", "runnerRoot", "nativeEvidence", "productName", "teamId"]);
  const value = { ...input, nativeEvidence: { ...input.nativeEvidence } };
  for (const name of ["baseRoot", "overlayRoot", "runnerRoot"]) absolute(value[name]);
  assert(value.runnerRoot === RUNNER);
  assert(typeof value.productName === "string" && typeof value.teamId === "string");
  return value;
}
function inspectRuntimeSources(input, clock) {
  const value = snapshotInput(input),
    s = state(clock);
  s.input = value;
  let token;
  try {
    fence(s);
    for (const dir of [value.baseRoot, value.overlayRoot, value.runnerRoot]) chain(dir);
    s.phase = "sources";
    // Validator exceptions can hide their internal acquisition outcome. Refuse
    // with uncertainty; do not manufacture an all-FD-clean proof from a throw.
    let base, overlay, plan;
    try {
      base = baseAPI.validateBundle(value.baseRoot);
      plan = overlayAPI.createOverlayPlan({ root: value.baseRoot });
      overlay = overlayAPI.validateOverlay({
        baseDescriptor: { root: value.baseRoot },
        overlayRoot: value.overlayRoot,
      });
    } catch {
      s.incomplete = true;
      throw Error("source-refused");
    }
    const baseManifest = snapshot(s, path.join(value.baseRoot, "manifest.json"));
    assert(hash(baseManifest) === baseAPI.REA_MANIFEST_SHA256);
    s.baseRows = rows(s, value.baseRoot, [
      ...base.files,
      { path: "manifest.json", bytes: baseManifest.length, sha256: hash(baseManifest) },
    ]);
    const overlayManifest = snapshot(s, path.join(value.overlayRoot, "overlay-manifest.json"));
    assert(hash(overlayManifest) === overlay.manifestSha256);
    s.overlayRows = rows(s, path.join(value.overlayRoot, "runtime"), overlay.files);
    assert.deepEqual(fs.readdirSync(value.overlayRoot).sort(), [
      "overlay-manifest.json",
      "runtime",
    ]);
    s.overlayManifest = {
      path: "manifest.json",
      bytes: overlayManifest.length,
      sha256: hash(overlayManifest),
    };
    assert(
      rowDigest(s.baseRows) === plan.upstreamTreeHash &&
        rowDigest(s.overlayRows) === plan.overlayTreeHash,
    );
    assert.deepEqual(overlay.patches, plan.patches);
    const runner = json(s, path.join(RUNNER, "source-inventory.json"));
    assert(
      runner.schemaVersion === 1 &&
        runner.kind === "openkals-rea-runner-source" &&
        runner.published.length === 17,
    );
    // The development source directory also owns tests/config; only published
    // rows are eligible. Its exact published-list digest remains authoritative.
    s.runnerRows = runner.published.map((row) => {
      keys(row, ["path", "bytes", "sha256"]);
      relative(row.path);
      const bytes = snapshot(s, path.join(RUNNER, row.path));
      assert(bytes.length === row.bytes && hash(bytes) === row.sha256);
      return { ...row };
    });
    assert(rowDigest(s.runnerRows) === runner.runtimeTreeSha256);
    s.phase = "native_evidence";
    s.native = inspectNative(s, value.nativeEvidence);
    s.expectations = {
      schemaVersion: 1,
      bindingVersion: "runtime-binding-v1",
      profileVersion: "owned-static-attestation-v2",
      productName: value.productName,
      teamId: value.teamId,
      upstream: {
        name: "rea-agents",
        version: "6.5.0",
        archiveSha256: baseAPI.REA_ARCHIVE_SHA256,
        lockSha256: baseAPI.REA_LOCK_SHA256,
        baseManifestSha256: hash(baseManifest),
        baseTreeSha256: plan.upstreamTreeHash,
        overlayManifestSha256: hash(overlayManifest),
        overlayTreeSha256: plan.overlayTreeHash,
      },
      patches: plan.patches,
      runnerSourceInventorySha256: runner.runtimeTreeSha256,
      native: s.native.roles.map(({ role, sourceTreeSha256, buildMetadataSha256 }) => ({
        role,
        sourceTreeSha256,
        buildMetadataSha256,
      })),
      entitlementsCanonicalization: "rea-entitlements-json-v1",
      attestationPolicy: "apple-anchor-ou-v1",
      budgetPolicy: "parent39-child39-v1",
      parentBootstrapPolicy: "owned-root1-plus-parent39-v1",
    };
    s.expectationBytes = encodeExpectations(s.expectations);
    freeze(s.expectations);
    s.proof = freeze({
      schemaVersion: 1,
      kind: "rea-stage-source-proof-v1",
      baseManifestSha256: hash(baseManifest),
      baseRowsSha256: rowDigest(s.baseRows),
      overlayManifestSha256: hash(overlayManifest),
      overlayRowsSha256: rowDigest(s.overlayRows),
      runnerInventorySha256: runner.runtimeTreeSha256,
      nativeReceiptSha256: s.native.receiptSha256,
      nativeSourceManifestSha256: s.native.sourceManifestSha256,
      nativeEvidenceSha256: hash(canonical(s.native)),
      expectationsSha256: hash(s.expectationBytes),
    });
    unchanged(s);
    fence(s);
    token = Object.freeze({
      schemaVersion: 1,
      kind: "rea-runtime-sources-v1",
      admitted: true,
      buildExpectations: s.expectations,
      sourceProofSha256: hash(canonical(s.proof)),
    });
    // Hashing/freezing belongs to this admission transaction too. Never expose
    // a useful sources capability after cancellation or the original end.
    fence(s);
  } catch {
    fail(s, s.phase === "native_evidence" ? "native_evidence" : "source_refused");
  }
  if (s.failure)
    token = Object.freeze({
      schemaVersion: 1,
      kind: "rea-runtime-sources-v1",
      admitted: false,
      buildExpectations: null,
      sourceProofSha256: null,
    });
  sources.set(token, s);
  return token;
}
function unchanged(s) {
  for (const row of s.inputs) {
    const bytes = read(s, row.path);
    assert(bytes.length === row.bytes && hash(bytes) === row.sha256);
  }
}
function mapping(s, description) {
  const list = [];
  function add(root, prefix, items) {
    for (const row of items)
      list.push({
        from: path.join(root, row.path),
        path: prefix + row.path,
        bytes: row.bytes,
        sha256: row.sha256,
      });
  }
  add(s.input.baseRoot, "base/", s.baseRows);
  add(path.join(s.input.overlayRoot, "runtime"), "overlay-v1/runtime/", s.overlayRows);
  list.push({
    from: path.join(s.input.overlayRoot, "overlay-manifest.json"),
    path: "overlay-v1/manifest.json",
    bytes: s.overlayManifest.bytes,
    sha256: s.overlayManifest.sha256,
  });
  add(RUNNER, "runner-v1/", s.runnerRows);
  for (const item of [description.binding, description.expectations])
    list.push({
      from: item.path,
      path: "runtime-binding-v1/" + path.basename(item.path),
      bytes: item.bytes,
      sha256: item.sha256,
    });
  for (const role of s.native.roles)
    list.push({
      from: role.binary.path,
      path: "native/darwin-arm64/" + path.basename(role.binary.path),
      bytes: role.binary.bytes,
      sha256: role.binary.unsignedSha256,
    });
  list.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
  assert(list.length <= 20000 && list.reduce((n, row) => n + row.bytes, 0) <= 268435456);
  const folded = new Set();
  for (const row of list) {
    relative(row.path);
    const key = row.path.toLowerCase();
    assert(!folded.has(key));
    folded.add(key);
  }
  for (const dir of induced(list)) {
    const key = dir.toLowerCase();
    assert(!folded.has(key));
    folded.add(key);
  }
  return list;
}
// Exceptions cannot prove that the compiler's privately retained IO joined.
// Keep that uncertainty sticky without retrying or borrowing its FD authority.
function borrowedDescription(s, binding) {
  try {
    return describeBindingBuild(binding, s.clockIdentity);
  } catch {
    s.incomplete = true;
    throw Error("binding-build-refused");
  }
}
function createRuntimeStagePlan(input, clock) {
  keys(input, ["sources", "binding", "freshStageRoot"]);
  const s = sources.get(input.sources);
  assert(s && s.clockIdentity === clock);
  const output = absolute(input.freshStageRoot);
  assert(!s.used);
  s.used = true;
  try {
    fence(s);
    s.phase = "plan";
    const description = borrowedDescription(s, input.binding);
    assert(description.originalEnd === s.end);
    s.binding = input.binding;
    s.description = description;
    s.output = output;
    s.compilerParent = path.dirname(path.dirname(description.binding.path));
    for (const root of [
      s.input.baseRoot,
      s.input.overlayRoot,
      RUNNER,
      s.input.nativeEvidence.artifactRoot,
      path.dirname(s.input.nativeEvidence.receiptPath),
      path.dirname(s.input.nativeEvidence.sourceManifestPath),
      s.compilerParent,
    ])
      disjoint(output, root);
    s.parent = path.dirname(output);
    s.parentStat = chain(s.parent);
    assert(!fs.existsSync(output));
    const expectationBytes = read(s, description.expectations.path, 65536);
    assert(expectationBytes.equals(s.expectationBytes));
    s.copyRows = mapping(s, description);
    unchanged(s);
    fence(s);
  } catch {
    fail(s, "binding_mismatch");
  }
  const token = Object.freeze({
    schemaVersion: 1,
    kind: "rea-runtime-stage-plan-v1",
    admitted: !s.failure,
  });
  plans.set(token, s);
  return token;
}
function guardDestination(s, target = s.output) {
  same(s.parentStat, chain(s.parent));
  if (!s.directories) return;
  assert(target === s.output || target.startsWith(s.output + path.sep));
  const components = path.relative(s.output, target).split(path.sep).filter(Boolean);
  assert(components.length <= 16);
  let current = s.output;
  same(s.directories.get(current), chain(current));
  for (const component of components) {
    current = path.join(current, component);
    const stat = s.directories.get(current);
    assert(stat); // Never adopt an existing unrecorded target directory.
    same(stat, chain(current));
  }
}
function guardAllDirectories(s) {
  guardDestination(s);
  for (const [directory, stat] of s.directories) same(stat, chain(directory));
}
function refreshOwnMutation(s, directory, before) {
  const after = chain(directory);
  assert(
    before.dev === after.dev &&
      before.ino === after.ino &&
      before.mode === after.mode &&
      before.uid === after.uid,
  );
  assert(after.nlink === before.nlink || after.nlink === before.nlink + 1);
  s.directories.set(directory, after);
}
function writeFile(s, row) {
  fence(s);
  guardDestination(s);
  const file = path.join(s.output, row.path),
    directory = path.dirname(file);
  const components = path.relative(s.output, directory).split(path.sep).filter(Boolean);
  let current = s.output;
  for (const component of components) {
    current = path.join(current, component);
    if (!fs.existsSync(current)) {
      const parent = path.dirname(current);
      guardDestination(s, parent);
      const before = s.directories.get(parent);
      assert(before);
      fence(s);
      fs.mkdirSync(current, { mode: 0o700 });
      refreshOwnMutation(s, parent, before);
      s.directories.set(current, chain(current));
    }
    guardDestination(s, current);
  }
  guardDestination(s, directory);
  const bytes = read(s, row.from);
  assert(bytes.length === row.bytes && hash(bytes) === row.sha256);
  guardDestination(s, directory);
  const beforeDirectory = s.directories.get(directory);
  assert(beforeDirectory);
  fence(s);
  const fd = fs.openSync(
    file,
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW,
    row.path.startsWith("native/") ? 0o700 : 0o600,
  );
  s.fds.add(fd);
  let original;
  try {
    original = fs.fstatSync(fd);
    assert(original.isFile() && original.nlink === 1 && original.uid === process.getuid());
    let offset = 0;
    while (offset < bytes.length) {
      const n = fs.writeSync(fd, bytes, offset, bytes.length - offset, offset);
      assert(n > 0);
      offset += n;
    }
    const after = fs.fstatSync(fd);
    assert(original.dev === after.dev && original.ino === after.ino && after.size === bytes.length);
    same(after, fs.lstatSync(file));
  } finally {
    try {
      fs.closeSync(fd);
      s.fds.delete(fd);
    } catch {
      fail(s, "io", true);
    }
  }
  refreshOwnMutation(s, directory, beforeDirectory);
  guardDestination(s, directory);
  const written = read(s, file);
  assert(written.equals(bytes));
  s.copied++;
}
function stageReceipt(s) {
  return freeze({
    schemaVersion: 1,
    phase: s.phase,
    check: s.check,
    failure: s.failure,
    incomplete: s.incomplete || s.fds.size > 0,
    passed: !s.failure,
    filesCopied: s.copied,
    pendingFD: s.fds.size,
  });
}
function stageRuntime(plan) {
  const s = plans.get(plan);
  assert(s && !s.stageAttempt);
  s.stageAttempt = true;
  try {
    fence(s);
    s.phase = "copy";
    guardDestination(s);
    assert(!fs.existsSync(s.output));
    borrowedDescription(s, s.binding);
    unchanged(s);
    guardDestination(s);
    fence(s);
    fs.mkdirSync(s.output, { mode: 0o700 });
    s.directories = new Map([[s.output, chain(s.output)]]);
    // Only our own root creation may change this parent's entry metadata.
    const next = chain(s.parent);
    assert(
      next.dev === s.parentStat.dev &&
        next.ino === s.parentStat.ino &&
        next.mode === s.parentStat.mode &&
        next.uid === s.parentStat.uid &&
        (next.nlink === s.parentStat.nlink || next.nlink === s.parentStat.nlink + 1),
    );
    s.parentStat = next;
    for (const row of s.copyRows) writeFile(s, row);
    s.phase = "verify";
    const inventory = s.copyRows.map(({ path: rel, bytes, sha256 }) => ({
      path: rel,
      bytes,
      sha256,
    }));
    s.check = "directories";
    guardAllDirectories(s);
    s.check = "tree";
    exactTree(s.output, inventory);
    s.check = "content";
    for (const row of inventory) {
      const file = path.join(s.output, row.path);
      guardDestination(s, path.dirname(file));
      const bytes = read(s, file);
      assert(bytes.length === row.bytes && hash(bytes) === row.sha256);
    }
    s.check = "source";
    unchanged(s);
    s.check = "binding";
    borrowedDescription(s, s.binding);
    s.check = "directories";
    guardAllDirectories(s);
    s.check = "final-fence";
    fence(s);
    const descriptor = freeze({
      schemaVersion: 1,
      kind: "rea-unsealed-runtime-v1",
      stageRoot: s.output,
      originalEnd: s.end,
      buildExpectations: s.expectations,
      inventoryDraft: inventory,
      inventoryDraftSha256: inventoryDigest(inventory),
      sourceProofSha256: hash(canonical(s.proof)),
      compilerProofSha256: s.description.sourceProofSha256,
      nativeEvidence: s.native,
    });
    fence(s);
    staged.set(descriptor, s);
    s.phase = "complete";
    return { state: "staged_unsealed", descriptor };
  } catch {
    fail(s, s.phase === "plan" ? "destination" : "io");
    return { state: "failed", receipt: stageReceipt(s) };
  }
}
// One-shot handoff to trusted signing construction. This verifies only the
// pre-release-signing tree; callers retain the baseline after authored mutation.
function consumeRuntimeStage(descriptor, clock) {
  const s = staged.get(descriptor);
  assert(s && s.clockIdentity === clock && !s.consumed);
  try {
    fence(s);
    s.phase = "verify";
    s.check = "directories";
    guardAllDirectories(s);
    s.check = "tree";
    exactTree(s.output, descriptor.inventoryDraft);
    s.check = "content";
    for (const row of descriptor.inventoryDraft) {
      guardDestination(s, path.dirname(path.join(s.output, row.path)));
      const bytes = read(s, path.join(s.output, row.path));
      assert(bytes.length === row.bytes && hash(bytes) === row.sha256);
    }
    s.check = "source";
    unchanged(s);
    s.check = "binding";
    borrowedDescription(s, s.binding);
    s.check = "directories";
    guardAllDirectories(s);
    assert(!s.incomplete && s.fds.size === 0);
    const baseline = {
      ...descriptor,
      inventoryDraftSha256: inventoryDigest(descriptor.inventoryDraft),
      sourceProofSha256: hash(canonical(s.proof)),
    };
    assert(baseline.inventoryDraftSha256 === descriptor.inventoryDraftSha256);
    assert(baseline.sourceProofSha256 === descriptor.sourceProofSha256);
    const result = freeze({ state: "consumed", baseline });
    s.check = "final-fence";
    fence(s);
    s.consumed = true;
    return result;
  } catch {
    fail(s, "io");
    return { state: "failed", receipt: stageReceipt(s) };
  }
}
module.exports = {
  inspectRuntimeSources,
  createRuntimeStagePlan,
  stageRuntime,
  consumeRuntimeStage,
};
