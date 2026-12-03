// Inert, build-only native plans. All process effects require an injected original-handle registry.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const SOURCE = path.resolve(__dirname, "../native/rea");
const TOOLCHAIN = Object.freeze({
  clang:
    "/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/clang",
  swiftc:
    "/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/swiftc",
  sdkRoot:
    "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk",
});
const SOURCES = [
  {
    role: "identity-c-bridge",
    name: "ExactOwnedProcessBridge.c",
    sha256: "a45fa50ad1183d62c7addc59575799a37d8b7bdd8712dbbaefe270de611170a9",
  },
  {
    role: "identity-header",
    name: "ExactOwnedProcessBridge.h",
    sha256: "89b3d2de6cede38e9156540d325956e50fc0ab5585fd55cc6d652a2861a1802a",
  },
  {
    role: "identity-swift",
    name: "ExactOwnedProcessReader.swift",
    sha256: "54213e875276a6e9db512391b0e19cca485fae61c8cc6bddab5bfe569b16c554",
  },
  {
    role: "group-observer",
    name: "group-observer.c",
    sha256: "a17ed838057643b18298035e1ed777be42f0a198a328fd1ae6a356bbcb3c8520",
  },
  {
    role: "group-policy",
    name: "group-policy.c",
    sha256: "85909174aa4d9580851c8909b5eb5269ec98f1adcac14e10e1923bcf94ffeaeb",
  },
  {
    role: "group-header",
    name: "group-policy.h",
    sha256: "306dc4d82e70959c73701741bfb7ed76154c27368eb9d82bdd5aadefa4d4d72a",
  },
];
const TOOL_PINS = [
  {
    path: "/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/clang",
    sha256: "7def90dd8829726686213a747fc5bff1583df933dae5edc55d755479e0bfe00a",
  },
  {
    path: "/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/swiftc",
    sha256: "2ed38571e92c0283091838c1649e27650ad9c99950288e883c7b2dc6c4ce89fb",
  },
  {
    path: "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk/SDKSettings.json",
    sha256: "f8d005f09381389167f9e0aeaa169bc9e7dff162ef22ca2fd8e98df7ff1acafe",
  },
  {
    path: "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk/usr/include/libproc.h",
    sha256: "246d87709fc6b9157ce5cf3c475656ac48e0e1ae8bbdc46cf45acd34294448cd",
  },
  {
    path: "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk/usr/include/sys/proc_info.h",
    sha256: "e427fa96b348537b21552b9de71e01039410bcad2cedee5584c5e5fddafd70fc",
  },
  {
    path: "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk/usr/include/unistd.h",
    sha256: "8d535079658f063bcef358ef4c1c1b52b8e88dacfc22cbf4db0f6bf8abe40637",
  },
  {
    path: "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk/usr/include/sys/errno.h",
    sha256: "109ace10e79b9467dee3b8c7890f1d5bea1102d982c521922e9d372ab9863c97",
  },
];
const PLIST = Buffer.from(
  '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict/>\n</plist>\n',
);
const plans = new WeakSet();
const executions = new WeakMap();
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
function keys(value, names) {
  assert(value && typeof value === "object" && !Array.isArray(value), "Invalid native build input");
  assert.deepEqual(Object.keys(value).sort(), [...names].sort(), "Unknown native build input");
  for (const name of names)
    assert(
      Object.getOwnPropertyDescriptor(value, name)?.get === undefined,
      "Native build getters rejected",
    );
}
function directory(root) {
  assert(
    typeof root === "string" && path.isAbsolute(root) && path.resolve(root) === root,
    "Canonical native directory required",
  );
  const stat = fs.lstatSync(root);
  assert(
    stat.isDirectory() && !stat.isSymbolicLink() && fs.realpathSync(root) === root,
    "Native directory alias rejected",
  );
  return root;
}
function absent(file) {
  try {
    fs.lstatSync(file);
    throw new Error("Native build output already exists");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
function fileIdentity(file, allowToolAlias = false) {
  const resolved = fs.realpathSync(file);
  assert(
    resolved === file ||
      (allowToolAlias &&
        file === TOOLCHAIN.swiftc &&
        resolved === path.join(path.dirname(TOOLCHAIN.swiftc), "swift-frontend")),
    "Native file alias rejected",
  );
  const stat = fs.lstatSync(resolved);
  assert(
    stat.isFile() && (allowToolAlias || stat.nlink === 1) && stat.size <= 512 * 1024 * 1024,
    "Invalid native file",
  );
  const fd = fs.openSync(resolved, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  const sha = createHash("sha256");
  try {
    const opened = fs.fstatSync(fd);
    assert(
      opened.dev === stat.dev && opened.ino === stat.ino && opened.size === stat.size,
      "Native file changed",
    );
    const buffer = Buffer.alloc(1024 * 1024);
    let count = 0;
    for (;;) {
      const n = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (n === 0) break;
      count += n;
      assert(count <= stat.size, "Native file grew");
      sha.update(buffer.subarray(0, n));
    }
    const after = fs.fstatSync(fd);
    assert(
      count === stat.size &&
        after.size === stat.size &&
        after.mtimeMs === stat.mtimeMs &&
        after.ctimeMs === stat.ctimeMs,
      "Native file changed",
    );
  } finally {
    fs.closeSync(fd);
  }
  return { path: file, realpath: resolved, bytes: stat.size, sha256: sha.digest("hex") };
}
function bindings() {
  directory(SOURCE);
  assert.deepEqual(
    fs.readdirSync(SOURCE).sort(),
    [...SOURCES.map((s) => s.name), "entitlements.rea.native.plist"].sort(),
    "Unexpected native source",
  );
  const sources = SOURCES.map((s) => {
    const row = fileIdentity(path.join(SOURCE, s.name));
    assert.equal(row.sha256, s.sha256, "Native source pin changed");
    return row;
  });
  const entitlements = fileIdentity(path.join(SOURCE, "entitlements.rea.native.plist"));
  assert.equal(entitlements.sha256, digest(PLIST), "Native entitlement policy changed");
  directory(TOOLCHAIN.sdkRoot);
  const toolchain = TOOL_PINS.map((p) => {
    const row = fileIdentity(p.path, true);
    assert.equal(row.sha256, p.sha256, "Compiler or SDK pin changed");
    return row;
  });
  assert.equal(
    toolchain[1].realpath,
    path.join(path.dirname(TOOLCHAIN.swiftc), "swift-frontend"),
    "Unexpected Swift compiler alias",
  );
  return [...sources, entitlements, ...toolchain];
}
function deepFreeze(value) {
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) deepFreeze(item);
    Object.freeze(value);
  }
  return value;
}
function createNativeBuildPlan(options) {
  keys(options, ["trustedSourceRoot", "freshBuildRoot", "reviewedToolchain"]);
  assert.equal(options.trustedSourceRoot, SOURCE, "Native source root is fixed");
  keys(options.reviewedToolchain, Object.keys(TOOLCHAIN));
  assert.deepEqual(options.reviewedToolchain, TOOLCHAIN, "Unreviewed compiler or SDK");
  const output = options.freshBuildRoot;
  assert(
    typeof output === "string" && path.isAbsolute(output) && path.resolve(output) === output,
    "Canonical build root required",
  );
  directory(path.dirname(output));
  assert(
    output !== SOURCE &&
      !output.startsWith(SOURCE + path.sep) &&
      !SOURCE.startsWith(output + path.sep),
    "Separate native build root required",
  );
  absent(output);
  const inputBindings = bindings();
  const sdk = TOOLCHAIN.sdkRoot;
  const shared = [
    "-target",
    "arm64-apple-macos12.0",
    "-std=c99",
    "-Wall",
    "-Wextra",
    "-Werror",
    "-O2",
    "-isysroot",
    sdk,
  ];
  const environment = {
    PATH: "/usr/bin:/bin",
    LANG: "en_US.UTF-8",
    TZ: "UTC",
    TMPDIR: path.join(output, "tmp"),
    SDKROOT: sdk,
    CLANG_MODULE_CACHE_PATH: path.join(output, "module-cache"),
  };
  const steps = [
    {
      kind: "compiler",
      role: "bridge",
      command: TOOLCHAIN.clang,
      args: [
        ...shared,
        "-c",
        path.join(SOURCE, "ExactOwnedProcessBridge.c"),
        "-o",
        path.join(output, "bridge.o"),
      ],
    },
    {
      kind: "compiler",
      role: "observer",
      command: TOOLCHAIN.swiftc,
      args: [
        "-target",
        "arm64-apple-macosx12.0",
        "-sdk",
        sdk,
        "-module-cache-path",
        path.join(output, "module-cache"),
        "-import-objc-header",
        path.join(SOURCE, "ExactOwnedProcessBridge.h"),
        "-parse-as-library",
        path.join(SOURCE, "ExactOwnedProcessReader.swift"),
        path.join(output, "bridge.o"),
        "-lproc",
        "-o",
        path.join(output, "observer"),
      ],
    },
    {
      kind: "compiler",
      role: "group-observer",
      command: TOOLCHAIN.clang,
      args: [
        ...shared,
        path.join(SOURCE, "group-policy.c"),
        path.join(SOURCE, "group-observer.c"),
        "-lproc",
        "-o",
        path.join(output, "group-observer"),
      ],
    },
  ].map((step) => Object.assign(step, { cwd: output, env: environment }));
  const sdkVersion = JSON.parse(
    fs.readFileSync(path.join(sdk, "SDKSettings.json"), "utf8"),
  ).Version;
  assert(
    typeof sdkVersion === "string" && /^\d+\.\d+(?:\.\d+)?$/u.test(sdkVersion),
    "Invalid reviewed SDK version",
  );
  const plan = deepFreeze({
    schemaVersion: 1,
    sdkVersion,
    compileOnly: true,
    sourceRoot: SOURCE,
    buildRoot: output,
    architecture: "arm64",
    minimumMacOS: "12.0",
    sdkQualification: "Selected headers and SDKSettings, not a complete SDK hash",
    bindings: inputBindings,
    steps,
  });
  plans.add(plan);
  return plan;
}
function registry(ports) {
  for (const name of [
    "now",
    "aborted",
    "launch",
    "wait",
    "endInput",
    "output",
    "dispose",
    "inventory",
  ])
    assert.equal(typeof ports[name], "function", `Missing original registry port: ${name}`);
  assert(
    Number.isFinite(ports.end) && ports.end > ports.now() && ports.end - ports.now() <= 60000,
    "One bounded original build deadline required",
  );
  return ports.end;
}
function fence(ports, end) {
  assert(!ports.aborted() && ports.now() < end, "Native original lease or cancellation refused");
}
function facts(record) {
  return {
    captured: record?.captured === true,
    closed: record?.closed === true,
    failed: record?.failed === true,
    code: Number.isInteger(record?.code) ? record.code : null,
    signal: record?.signal === null ? null : "present",
  };
}
function reconcile(view, seen) {
  assert(
    Array.isArray(view.records) && Array.isArray(view.attempts),
    "Invalid original registry inventory",
  );
  assert(
    view.records.length <= 16 && view.attempts.length <= 16,
    "Native original registry budget",
  );
  assert.equal(
    view.attempts.filter((a) => a.originalReturned === true).length,
    view.records.length,
    "Original registry allocation mismatch",
  );
  assert.equal(
    new Set(view.records).size,
    view.records.length,
    "Duplicate original registry record",
  );
  for (const record of seen)
    assert(view.records.includes(record), "Original handle absent from registry");
  assert(
    view.records.every((r) => r.closed === true && r.captured === true && r.failed === false),
    "Unclosed original native command",
  );
  return view.records.map(facts);
}
async function command(ports, end, spec, seen, inspection = false, observe = () => {}) {
  fence(ports, end);
  const admission = ports.inventory();
  assert(
    Array.isArray(admission.attempts) &&
      Array.isArray(admission.records) &&
      admission.attempts.length < 16 &&
      admission.records.length < 16,
    "Native original registry budget",
  );
  const record = ports.launch(spec, { end });
  const duplicate = seen.includes(record);
  seen.push(record);
  assert(!duplicate, "Original native command handle reused");
  assert(
    record && record.captured === true && record.done && typeof record.done.then === "function",
    "Original native command not captured",
  );
  ports.endInput(record);
  await ports.wait(record.done, end);
  fence(ports, end);
  const io = ports.output(record);
  assert(
    Number.isSafeInteger(io.stdoutBytes) &&
      io.stdoutBytes >= 0 &&
      io.stdoutBytes <= 65536 &&
      io.stderrBytes === 0,
    "Native command output refused",
  );
  if (inspection) {
    assert(
      typeof io.stdout === "string" && Buffer.byteLength(io.stdout) === io.stdoutBytes,
      "Native inspection output invalid",
    );
    observe({
      role: spec.role,
      tool: path.basename(spec.command),
      stdoutBytes: io.stdoutBytes,
      stdoutSha256: digest(io.stdout),
    });
  }
  assert(
    record.closed === true &&
      record.failed === false &&
      record.code === 0 &&
      record.signal === null,
    "Native command did not close normally",
  );
  if (inspection) return io.stdout;
  return undefined;
}
function unchanged(plan) {
  assert.deepEqual(bindings(), plan.bindings, "Native input bindings changed");
}
// Required ports: now/end/aborted, launch(spec,{end}), endInput(original),
// wait(original.done,end), output(original), dispose(end), inventory()->{records,attempts}.
// output returns bounded stdout text/count and stderr count. Never return raw errors.
// launch must synchronously register the original before stream binding; dispose joins that same registry.
// A timeout, absent original, or false cleanup is a failed retained output, never a retry or broad kill.
async function executeNativeBuild(plan, ports) {
  assert(plans.has(plan), "Unvalidated native build plan");
  const end = registry(ports);
  const seen = [];
  const receipt = {
    schemaVersion: 1,
    compileOnly: true,
    observerExecuted: false,
    passed: false,
    phase: "preflight",
    failures: [],
    resources: [],
    outputs: [],
    cleanup: { cleaned: false },
  };
  try {
    fence(ports, end);
    unchanged(plan);
    absent(plan.buildRoot);
    fs.mkdirSync(plan.buildRoot, { mode: 0o700 });
    for (const name of ["tmp", "module-cache"])
      fs.mkdirSync(path.join(plan.buildRoot, name), { mode: 0o700 });
    for (const step of plan.steps) {
      receipt.phase = step.role;
      await command(ports, end, step, seen);
    }
    receipt.phase = "artifacts";
    unchanged(plan);
    receipt.outputs = ["observer", "group-observer"].map((name) =>
      fileIdentity(path.join(plan.buildRoot, name)),
    );
    receipt.passed = true;
  } catch {
    receipt.failures.push(`native-build-${receipt.phase}`);
  } finally {
    receipt.resources = seen.slice(0, 16).map(facts);
    try {
      const cleanup = await ports.wait(ports.dispose(end), end);
      receipt.cleanup = { cleaned: cleanup?.cleaned === true };
      receipt.resources = seen.slice(0, 16).map(facts);
      const view = ports.inventory();
      if (Array.isArray(view.records)) receipt.resources = view.records.slice(0, 16).map(facts);
      receipt.resources = reconcile(view, seen);
      assert(receipt.cleanup?.cleaned === true && ports.now() < end && !ports.aborted());
    } catch {
      receipt.passed = false;
      receipt.failures.push("native-build-cleanup");
    }
  }
  if (receipt.passed)
    executions.set(receipt, { plan, end, outputs: receipt.outputs.map((r) => ({ ...r })) });
  return receipt;
}
function parseMetadata(role, arch, build, loads, expectedSDK) {
  assert.equal(arch.trim(), "arm64", "Native architecture changed");
  const platforms = [...build.matchAll(/^\s*platform\s+(\S+)\s*$/gmu)].map((m) => m[1]);
  const versions = [...build.matchAll(/^\s*minos\s+(\S+)\s*$/gmu)].map((m) => m[1]);
  assert.equal(platforms.length, 1, "Native platform ambiguity");
  assert(["1", "MACOS"].includes(platforms[0]), "Native platform changed");
  assert.equal(versions.length, 1);
  assert(["12.0", "12.0.0"].includes(versions[0]), "Native minimum OS changed");
  const sdks = [...build.matchAll(/^\s*sdk\s+(\S+)\s*$/gmu)].map((m) => m[1]);
  assert.deepEqual(sdks, [expectedSDK], "Native build SDK changed");
  const dependencies = [];
  const rpaths = [];
  const blocks = loads.split(/Load command \d+\r?\n/u).slice(1);
  assert(blocks.length > 0 && blocks.length <= 128, "Native load commands missing or oversized");
  for (const block of blocks) {
    const kind = block.match(/^\s*cmd\s+(\S+)\s*$/mu)?.[1];
    assert(kind, "Native load command malformed");
    if (kind.includes("DYLIB")) {
      assert(
        ["LC_LOAD_DYLIB", "LC_LOAD_WEAK_DYLIB"].includes(kind),
        "Unexpected native dependency load kind",
      );
      const name = block.match(/^\s*name\s+(\S+)\s+\(offset \d+\)\s*$/mu)?.[1];
      assert(name, "Native dependency name malformed");
      dependencies.push({ path: name, weak: kind === "LC_LOAD_WEAK_DYLIB" });
    }
    if (kind === "LC_RPATH") {
      const value = block.match(/^\s*path\s+(\S+)\s+\(offset \d+\)\s*$/mu)?.[1];
      assert(value, "Native rpath malformed");
      rpaths.push(value);
    }
  }
  const required =
    role === "observer"
      ? [
          "/usr/lib/libSystem.B.dylib",
          "/usr/lib/libc++.1.dylib",
          "/usr/lib/swift/libswiftCore.dylib",
        ]
      : ["/usr/lib/libSystem.B.dylib"];
  const weakAllowed =
    role === "observer"
      ? ["/usr/lib/swift/libswiftDarwin.dylib", "/usr/lib/swift/libswift_Concurrency.dylib"]
      : [];
  assert.equal(
    new Set(dependencies.map((d) => d.path)).size,
    dependencies.length,
    "Duplicate native dependency",
  );
  assert.deepEqual(
    dependencies
      .filter((d) => !d.weak)
      .map((d) => d.path)
      .sort(),
    required.sort(),
    "Native required dependencies changed",
  );
  assert(
    dependencies.filter((d) => d.weak).every((d) => weakAllowed.includes(d.path)),
    "Native weak dependency changed",
  );
  if (role === "observer")
    assert(
      dependencies.some((d) => d.path === "/usr/lib/swift/libswiftDarwin.dylib" && d.weak),
      "Reviewed weak Darwin dependency missing",
    );
  assert.deepEqual(
    rpaths,
    role === "observer" ? ["/usr/lib/swift"] : [],
    "Native runtime paths changed",
  );
  return {
    architecture: "arm64",
    minimumMacOS: "12.0",
    sdkVersion: expectedSDK,
    dependencies,
    rpaths,
  };
}
async function inspectNativeArtifacts(receipt, ports) {
  const owned = executions.get(receipt);
  assert(owned, "Unvalidated native build outputs");
  const end = registry(ports);
  assert(end <= owned.end, "Native inspection cannot renew build deadline");
  const seen = [];
  const result = {
    schemaVersion: 1,
    observerExecuted: false,
    passed: false,
    failures: [],
    artifacts: [],
    reports: [],
    resources: [],
    cleanup: { cleaned: false },
  };
  try {
    unchanged(owned.plan);
    assert.deepEqual(
      owned.outputs.map((o) => fileIdentity(o.path)),
      owned.outputs,
      "Native output changed before inspection",
    );
    for (const output of owned.outputs) {
      const role = path.basename(output.path);
      const reports = [];
      for (const [tool, args] of [
        ["lipo", ["-archs", output.path]],
        ["vtool", ["-show-build", output.path]],
        ["otool", ["-l", output.path]],
      ]) {
        const spec = {
          kind: "inspection",
          role,
          command: `/usr/bin/${tool}`,
          args,
          cwd: owned.plan.buildRoot,
          env: owned.plan.steps[0].env,
        };
        const text = await command(ports, end, spec, seen, true, (row) => result.reports.push(row));
        reports.push(text);
      }
      const metadata = parseMetadata(role, ...reports, owned.plan.sdkVersion);
      result.artifacts.push({
        ...output,
        ...metadata,
        inspectionStdoutSha256: reports.map(digest),
      });
    }
    unchanged(owned.plan);
    assert.deepEqual(
      owned.outputs.map((o) => fileIdentity(o.path)),
      owned.outputs,
      "Native output changed during inspection",
    );
    result.passed = true;
  } catch {
    result.failures.push("native-inspection-refused");
  } finally {
    result.resources = seen.slice(0, 16).map(facts);
    try {
      const cleanup = await ports.wait(ports.dispose(end), end);
      result.cleanup = { cleaned: cleanup?.cleaned === true };
      result.resources = seen.slice(0, 16).map(facts);
      const view = ports.inventory();
      if (Array.isArray(view.records)) result.resources = view.records.slice(0, 16).map(facts);
      result.resources = reconcile(view, seen);
      assert(result.cleanup?.cleaned === true && ports.now() < end && !ports.aborted());
    } catch {
      result.passed = false;
      result.failures.push("native-inspection-cleanup");
    }
  }
  return result;
}
module.exports = { createNativeBuildPlan, executeNativeBuild, inspectNativeArtifacts };
