// Inert build-only binding compiler. No esbuild import/service or process launch here.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { encodeExpectations } = require("../rea-attestation/expectations.mjs");
const HOST = path.resolve(__dirname, "../../..");
const PINNED = {
  source: [
    {
      path: "packages/desktop/rea-attestation/binding.mjs",
      bytes: 1439,
      sha256: "d4073ff6626fb33c1f39a66b59e5c41d5c028d4736d0cd3e9b7afbe45abc3371",
    },
    {
      path: "packages/desktop/rea-attestation/binding-core.mjs",
      bytes: 15611,
      sha256: "da2e8a466aad0cdf5626b8977cf63554ec8b45c03f4f7bc67d112f584954f8e3",
    },
    {
      path: "packages/desktop/rea-attestation/expectations.mjs",
      bytes: 5308,
      sha256: "9b8279814d54d24ac0ca23e45a4f65180e275c5702600f400e87aec06181f473",
    },
    {
      path: "packages/desktop/rea-attestation/signatures.mjs",
      bytes: 19418,
      sha256: "57ff04812263c355c8d1131d65fb043fb383db30e2bd65099be2176bc2a52758",
    },
    {
      path: "packages/desktop/rea-attestation/entitlements.mjs",
      bytes: 6054,
      sha256: "428f8f298e00ce271a1070e2f09ee6712455ce59b52866bc7d693cc0f519834a",
    },
    {
      path: "packages/desktop/src/daemon/rea-runtime.ts",
      bytes: 14905,
      sha256: "4a68c40d70f17f5c0c850db6980ab13d6b94f261484957a0d41617c4ddd20d11",
    },
    {
      path: "packages/desktop/rea-runtime/protocol.mjs",
      bytes: 15252,
      sha256: "4534194b5a9f59c7b0386a7536209c4870d22c108a750fde7ca22979a407e054",
    },
    {
      path: "node_modules/@xmldom/xmldom/lib/conventions.js",
      bytes: 5555,
      sha256: "0157397bb6cd2c43c094a070b1d9cd18af5557a0c902e053ba8498b1726a37f7",
    },
    {
      path: "node_modules/@xmldom/xmldom/lib/dom-parser.js",
      bytes: 8402,
      sha256: "fa061347d6ff3951ea21c46a12585e38373027c0bfc469bf9600da57fd37f393",
    },
    {
      path: "node_modules/@xmldom/xmldom/lib/dom.js",
      bytes: 56385,
      sha256: "35cd72bcffed345f3ed1e03f2dfa9829e5835f5f27b321e6f2fe1334793010f6",
    },
    {
      path: "node_modules/@xmldom/xmldom/lib/entities.js",
      bytes: 44465,
      sha256: "332cda4081c610fdadc0266867ee5ed9f945c99d471ea7234ec61ba00cbf0e40",
    },
    {
      path: "node_modules/@xmldom/xmldom/lib/index.js",
      bytes: 173,
      sha256: "9deb4e9d6d730a51c1c2b05238f8684d01e87f72b9861ba2adcad537ffc56586",
    },
    {
      path: "node_modules/@xmldom/xmldom/lib/sax.js",
      bytes: 19386,
      sha256: "89145f5ea874d516a8a4b1c0537d27c2fe6d6391fc6c3858329f5b19707179ac",
    },
  ],
  resolution: [
    {
      path: "package.json",
      bytes: 11944,
      sha256: "8a33ff7585e9ad01e01ff3439c491339ecffea52585c926a653228afa75d10b9",
    },
    {
      path: "packages/desktop/package.json",
      bytes: 2666,
      sha256: "d1a1c3bb4476100836e49af31fbb46ea48955b2d650ef092ca99aeedc485764c",
    },
    {
      path: "node_modules/@xmldom/xmldom/package.json",
      bytes: 1562,
      sha256: "aec50ebb8a0cabb93f3de585cc234edf933ed5e5a41bf67d909065ea807c24d8",
    },
    {
      path: "node_modules/esbuild/package.json",
      bytes: 1463,
      sha256: "24655ca1d9c91fe7517a99ec27bf1125b46efae71b54a55125d2a930b6ad61f9",
    },
    {
      path: "node_modules/esbuild/lib/main.js",
      bytes: 88698,
      sha256: "b090fe57c79c677256a242703ea07bb2191eced357bece2f9a25539443da070c",
    },
    {
      path: "node_modules/esbuild/lib/main.d.ts",
      bytes: 23392,
      sha256: "161c8e0690c46021506e32fda85956d785b70f309ae97011fd27374c065cac9b",
    },
    {
      path: "node_modules/@esbuild/darwin-arm64/package.json",
      bytes: 382,
      sha256: "dfee7e3a440bfd7bdd158d7f3c7ffa8984b7bcc4aa154a87377ac7cb2cf364ea",
    },
    {
      path: "node_modules/@esbuild/darwin-arm64/bin/esbuild",
      bytes: 10385170,
      sha256: "79fffbb53be7306c1505f97281b63a01902f53ac56682c61f673c78011c5dd14",
    },
    {
      path: "node_modules/esbuild/bin/esbuild",
      bytes: 10385170,
      sha256: "79fffbb53be7306c1505f97281b63a01902f53ac56682c61f673c78011c5dd14",
    },
    {
      path: "node_modules/esbuild/install.js",
      bytes: 11160,
      sha256: "10f6fa3644d8d23d066ff67b0ae449074e75884503546a9fedb667f1dcb9ade2",
    },
  ],
};
const BUILTINS = Object.freeze([
  "node:assert/strict",
  "node:crypto",
  "node:fs",
  "node:fs/promises",
  "node:path",
]);
const plans = new WeakMap(),
  descriptors = new WeakMap();
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
function keys(value, required, optional = []) {
  assert(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.getPrototypeOf(value) === Object.prototype,
  );
  assert(required.every((k) => Object.hasOwn(value, k)));
  for (const name of Object.keys(value))
    assert(
      [...required, ...optional].includes(name) &&
        !Object.getOwnPropertyDescriptor(value, name).get,
    );
  return value;
}
function freeze(value) {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
function same(a, b) {
  return ["dev", "ino", "size", "mode", "uid", "nlink", "mtimeMs", "ctimeMs"].every(
    (k) => a[k] === b[k],
  );
}
function canonical(file, directory) {
  assert(
    typeof file === "string" &&
      path.isAbsolute(file) &&
      path.resolve(file) === file &&
      file !== "/",
  );
  let part = path.parse(file).root;
  const names = file.slice(part.length).split(path.sep);
  for (const [index, name] of names.entries()) {
    part = path.join(part, name);
    const s = fs.lstatSync(part);
    assert(
      !s.isSymbolicLink() && (index < names.length - 1 || directory ? s.isDirectory() : s.isFile()),
    );
  }
  assert(fs.realpathSync(file) === file);
}
function fail(state, code, incomplete = false) {
  state.failure ??= code;
  state.incomplete ||= incomplete;
}
function fence(state) {
  state.cancelled ||= state.clock.aborted();
  state.deadline ||= state.clock.now() >= state.end;
  assert(!state.cancelled && !state.deadline);
}
// IO state exists before every open. Failed original close is retained, never retried or called clean.
const COMPILER_ALIASES = Object.freeze([
  path.join(HOST, "node_modules/@esbuild/darwin-arm64/bin/esbuild"),
  path.join(HOST, "node_modules/esbuild/bin/esbuild"),
]);
// Exact reviewed esbuild install.js optimization only; every other file remains nlink1.
function aliasPair(file) {
  if (!COMPILER_ALIASES.includes(file)) return null;
  for (const name of COMPILER_ALIASES) canonical(name, false);
  const pair = COMPILER_ALIASES.map((name) => fs.lstatSync(name));
  assert(
    pair.every(
      (s) =>
        s.isFile() &&
        s.nlink === 2 &&
        s.uid === process.getuid() &&
        s.mode === 0o100755 &&
        s.size === 10385170,
    ),
  );
  assert(same(pair[0], pair[1]));
  return pair[0];
}
function read(state, file, cap) {
  fence(state);
  canonical(file, false);
  const pair = aliasPair(file);
  const before = fs.lstatSync(file);
  assert(
    before.isFile() &&
      before.nlink === (pair ? 2 : 1) &&
      before.size <= Math.min(cap, pair ? 16777216 : cap),
  );
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  state.fds.add(fd);
  let bytes,
    invalid = false;
  try {
    const opened = fs.fstatSync(fd);
    assert(same(before, opened));
    if (pair) assert(same(pair, opened));
    const data = Buffer.alloc(opened.size + 1);
    let count = 0;
    while (count < data.length) {
      fence(state);
      const n = fs.readSync(fd, data, count, data.length - count, null);
      if (n === 0) break;
      count += n;
    }
    assert(
      count === opened.size && same(opened, fs.fstatSync(fd)) && same(opened, fs.lstatSync(file)),
    );
    if (pair) assert(same(pair, aliasPair(file)));
    bytes = data.subarray(0, count);
  } catch {
    invalid = true;
  }
  try {
    fs.closeSync(fd);
    state.fds.delete(fd);
  } catch {
    fail(state, "cleanup_uncertain", true);
    throw Error("binding-build-refused");
  }
  assert(!invalid);
  fence(state);
  return bytes;
}
function sameDirectoryIdentity(a, b) {
  return ["dev", "ino", "mode", "uid"].every((k) => a[k] === b[k]);
}
function guardParent(state) {
  fence(state);
  canonical(state.parent, true);
  const current = fs.lstatSync(state.parent);
  assert(current.uid === process.getuid() && same(current, state.parentIdentity));
}
function guardOutput(state) {
  guardParent(state);
  canonical(state.output, true);
  assert(state.outputIdentity && same(fs.lstatSync(state.output), state.outputIdentity));
}
function captureCreatedRoot(state) {
  canonical(state.parent, true);
  canonical(state.output, true);
  const parent = fs.lstatSync(state.parent);
  // Our mkdir can change parent size/timestamps/nlink; never bless a different parent.
  assert(["dev", "ino", "mode", "uid"].every((k) => parent[k] === state.parentIdentity[k]));
  assert(parent.uid === process.getuid());
  state.parentIdentity = parent;
  const root = fs.lstatSync(state.output);
  assert(root.uid === process.getuid());
  state.outputIdentity = root;
}
function refreshWrittenRoot(state) {
  guardParent(state);
  canonical(state.output, true);
  const root = fs.lstatSync(state.output);
  assert(sameDirectoryIdentity(root, state.outputIdentity));
  assert(
    root.nlink === state.outputIdentity.nlink || root.nlink === state.outputIdentity.nlink + 1,
  );
  // Only the known exclusive file creation may update this same directory's metadata.
  state.outputIdentity = root;
}
function write(state, file, bytes) {
  guardOutput(state);
  fence(state);
  const fd = fs.openSync(
    file,
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW,
    0o600,
  );
  state.fds.add(fd);
  let invalid = false;
  try {
    let count = 0;
    while (count < bytes.length) {
      fence(state);
      const n = fs.writeSync(fd, bytes, count, bytes.length - count, null);
      assert(n > 0);
      count += n;
    }
    const stat = fs.fstatSync(fd);
    assert(stat.isFile() && stat.nlink === 1 && stat.size === bytes.length);
  } catch {
    invalid = true;
  }
  try {
    fs.closeSync(fd);
    state.fds.delete(fd);
  } catch {
    fail(state, "cleanup_uncertain", true);
    throw Error("binding-build-refused");
  }
  assert(!invalid);
  refreshWrittenRoot(state);
  fence(state);
}
function row(state, relative, cap = 8388608) {
  const bytes = read(state, path.join(HOST, relative), cap);
  return { path: relative, bytes: bytes.length, sha256: hash(bytes) };
}
function absent(file) {
  try {
    fs.lstatSync(file);
    throw Error("binding-build-refused");
  } catch (error) {
    assert(error.code === "ENOENT");
  }
}
function disjoint(a, b) {
  assert(a !== b && !a.startsWith(b + path.sep) && !b.startsWith(a + path.sep));
}
function pinRows(state) {
  const check = (items, cap) =>
    items.map((expected) => {
      const actual = row(state, expected.path, Math.min(cap, expected.bytes));
      assert.deepEqual(actual, expected);
      return actual;
    });
  const source = check(PINNED.source, 8388608);
  assert(source.length === 13 && source.reduce((n, r) => n + r.bytes, 0) <= 33554432);
  const resolution = check(PINNED.resolution, 16777216);
  const version = JSON.parse(
    read(state, path.join(HOST, "node_modules/esbuild/package.json"), 1048576),
  );
  assert(version.name === "esbuild" && version.version === "0.27.3");
  return { source, resolution };
}
function snapshotClock(clock) {
  keys(clock, ["originalEnd", "now", "wait", "aborted"]);
  assert(Number.isSafeInteger(clock.originalEnd));
  for (const name of ["now", "wait", "aborted"]) assert(typeof clock[name] === "function");
  return Object.freeze({
    originalEnd: clock.originalEnd,
    now: clock.now.bind(clock),
    wait: clock.wait.bind(clock),
    aborted: clock.aborted.bind(clock),
  });
}
function createBindingBuildPlan(input, clock) {
  keys(input, ["freshOutputRoot", "buildExpectations"]);
  const bytes = encodeExpectations(input.buildExpectations),
    clocks = snapshotClock(clock);
  assert(
    typeof input.freshOutputRoot === "string" &&
      path.isAbsolute(input.freshOutputRoot) &&
      path.resolve(input.freshOutputRoot) === input.freshOutputRoot,
  );
  const output = input.freshOutputRoot;
  // Allocate before IO so a refusal after acquisition still has a branded retained owner.
  const state = {
    clock: clocks,
    clockIdentity: clock,
    end: clocks.originalEnd,
    output,
    parent: path.dirname(output),
    parentIdentity: null,
    outputIdentity: null,
    expectations: bytes,
    fds: new Set(),
    failure: null,
    sourcePinsMatched: false,
    deadline: false,
    cancelled: false,
    incomplete: false,
    phase: "admission",
    sourceRows: [],
    resolutionRows: [],
    moduleRow: null,
    execution: null,
    buildOriginal: null,
    stopOriginal: null,
    buildStarted: false,
    buildSettled: false,
    buildRejected: false,
    stopStarted: false,
    stopSettled: false,
    stopRejected: false,
    descriptor: null,
  };
  try {
    fence(state);
    canonical(path.dirname(output), true);
    assert(fs.lstatSync(path.dirname(output)).uid === process.getuid());
    state.parentIdentity = fs.lstatSync(state.parent);
    disjoint(output, HOST);
    absent(output);
    state.phase = "source_pin";
    const pins = pinRows(state);
    state.sourceRows = pins.source;
    state.resolutionRows = pins.resolution;
    state.moduleRow = row(state, path.relative(HOST, __filename));
    state.sourcePinsMatched = true;
    fence(state);
  } catch {
    fail(state, state.failure ?? state.phase, state.fds.size > 0);
  }
  const plan = Object.freeze({
    schemaVersion: 1,
    kind: "rea-binding-build-plan-v1",
    admitted: state.failure === null,
  });
  plans.set(plan, state);
  return plan;
}
function spec(state) {
  return Object.freeze({
    absWorkingDir: HOST,
    entryPoints: [path.join(HOST, "packages/desktop/rea-attestation/binding.mjs")],
    outfile: path.join(state.output, "binding.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "es2022",
    packages: "bundle",
    external: ["node:*"],
    write: false,
    metafile: true,
    sourcemap: false,
    legalComments: "none",
    logLevel: "silent",
  });
}
function uint(value, cap) {
  assert(Number.isSafeInteger(value) && value >= 0 && value <= cap);
  return value;
}
function boundedText(value, max = 1024) {
  assert(
    typeof value === "string" &&
      Buffer.byteLength(value) > 0 &&
      Buffer.byteLength(value) <= max &&
      !Array.from(value).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127),
  );
  return value;
}
function metaPath(name) {
  boundedText(name);
  assert(
    !path.isAbsolute(name) &&
      !name.includes("\\") &&
      name.split("/").every((p) => p && p !== "." && p !== ".."),
  );
  return name;
}
function validateOutputImports(list) {
  // Separate source modules retain separate ESM imports in esbuild's output.
  // This exact multiset belongs to the pinned thirteen-source closure above.
  const expectedImports = new Map([
    ["node:assert/strict", 4],
    ["node:crypto", 4],
    ["node:path", 3],
    ["node:fs", 1],
    ["node:fs/promises", 1],
  ]);
  assert(Array.isArray(list) && list.length === 13);
  for (const item of list) {
    keys(item, ["path", "kind", "external"]);
    assert(item.kind === "import-statement" && item.external === true);
    const remaining = expectedImports.get(item.path);
    assert(remaining !== undefined && remaining > 0);
    expectedImports.set(item.path, remaining - 1);
  }
  assert([...expectedImports.values()].every((remaining) => remaining === 0));
}
function validateResult(state, result, options) {
  keys(result, ["errors", "warnings", "outputFiles", "metafile"], ["mangleCache"]);
  assert(
    Array.isArray(result.errors) &&
      !result.errors.length &&
      Array.isArray(result.warnings) &&
      !result.warnings.length,
  );
  assert(Array.isArray(result.outputFiles) && result.outputFiles.length === 1);
  const file = result.outputFiles[0];
  assert(
    Object.getOwnPropertyDescriptor(file, "path")?.get === undefined &&
      Object.getOwnPropertyDescriptor(file, "contents")?.get === undefined &&
      file.path === options.outfile,
  );
  assert(
    file.contents instanceof Uint8Array &&
      file.contents.length > 0 &&
      file.contents.length <= 8388608,
  );
  const bytes = Buffer.from(file.contents);
  const meta = keys(result.metafile, ["inputs", "outputs"]);
  keys(
    meta.inputs,
    state.sourceRows.map((r) => r.path),
  );
  // esbuild metafile names use absWorkingDir-relative paths by default.
  // Compare only the trusted derived key; never normalize incoming metadata.
  const outputKey = path.relative(options.absWorkingDir, options.outfile).split(path.sep).join("/");
  keys(meta.outputs, [outputKey]);
  let importCount = 0;
  const imports = (list) => {
    assert(Array.isArray(list) && list.length <= 32);
    const seen = new Set();
    for (const item of list) {
      keys(item, ["path", "kind"], ["external", "original"]);
      boundedText(item.path);
      assert(!seen.has(item.path));
      seen.add(item.path);
      assert(
        ["import-statement", "require-call", "dynamic-import", "require-resolve"].includes(
          item.kind,
        ),
      );
      if (Object.hasOwn(item, "original")) boundedText(item.original);
      if (item.external === true) assert(BUILTINS.includes(item.path));
      else {
        assert(item.external === undefined);
        metaPath(item.path);
        assert(state.sourceRows.some((r) => r.path === item.path));
      }
    }
    importCount += list.length;
    assert(importCount <= 128);
  };
  for (const source of state.sourceRows) {
    const item = keys(meta.inputs[source.path], ["bytes", "imports"], ["format"]);
    assert(uint(item.bytes, 8388608) === source.bytes);
    if (item.format !== undefined) assert(["esm", "cjs"].includes(item.format));
    imports(item.imports);
  }
  const output = keys(meta.outputs[outputKey], [
    "bytes",
    "inputs",
    "imports",
    "exports",
    "entryPoint",
  ]);
  assert(
    uint(output.bytes, 8388608) === bytes.length &&
      output.entryPoint === "packages/desktop/rea-attestation/binding.mjs",
  );
  assert(
    Array.isArray(output.exports) &&
      output.exports.length === 3 &&
      [...output.exports].sort().join(",") === "bindingVersion,createParentSession,createSession",
  );
  validateOutputImports(output.imports);
  importCount += output.imports.length;
  assert(importCount <= 128);
  keys(
    output.inputs,
    [],
    state.sourceRows.map((r) => r.path),
  );
  assert(Object.keys(output.inputs).length <= 13);
  for (const part of Object.values(output.inputs)) {
    keys(part, ["bytesInOutput"]);
    uint(part.bytesInOutput, 8388608);
  }
  const metaBytes = Buffer.from(JSON.stringify(meta));
  assert(metaBytes.length <= 1048576);
  return { bytes, metafileSha256: hash(metaBytes) };
}
function unchanged(state) {
  try {
    const pins = pinRows(state);
    assert.deepEqual(pins.source, state.sourceRows);
    assert.deepEqual(pins.resolution, state.resolutionRows);
    assert.deepEqual(row(state, path.relative(HOST, __filename)), state.moduleRow);
    state.sourcePinsMatched = true;
  } catch {
    state.sourcePinsMatched = false;
    throw Error("binding-build-refused");
  }
}

function receipt(state) {
  return Object.freeze({
    schemaVersion: 1,
    phase: state.phase,
    sourcePinsMatched: state.sourcePinsMatched,
    deadline: state.deadline,
    cancelled: state.cancelled,
    failure: state.failure,
    incomplete:
      state.incomplete ||
      state.fds.size > 0 ||
      (state.buildStarted && !state.buildSettled) ||
      (state.stopStarted && !state.stopSettled),
    buildStarted: state.buildStarted,
    buildSettled: state.buildSettled,
    buildRejected: state.buildRejected,
    stopStarted: state.stopStarted,
    stopSettled: state.stopSettled,
    stopRejected: state.stopRejected,
    outputCounts: state.descriptor ? 2 : 0,
    passed: state.descriptor !== null && state.failure === null,
  });
}
function executeBindingBuild(plan, compiler) {
  const state = plans.get(plan);
  assert(state, "binding-build-refused");
  if (state.execution) return state.execution;
  let finish;
  state.execution = new Promise((resolve) => {
    finish = resolve;
  });
  let build, stop;
  try {
    keys(compiler, ["build", "stop"]);
    assert(typeof compiler.build === "function" && typeof compiler.stop === "function");
    build = compiler.build.bind(compiler);
    stop = compiler.stop.bind(compiler);
  } catch {
    fail(state, "admission");
  }
  async function run() {
    if (state.failure) return Object.freeze({ state: "failed", receipt: receipt(state) });
    let compiled;
    try {
      fence(state);
      state.phase = "compiler_pin";
      unchanged(state);
      guardParent(state);
      absent(state.output);
      const options = spec(state);
      state.phase = "compiler";
      state.buildStarted = true;
      try {
        state.buildOriginal = build(options);
        assert(state.buildOriginal && typeof state.buildOriginal.then === "function");
      } catch {
        state.buildRejected = true;
        state.buildSettled = true;
        fail(state, "compiler", true);
        throw Error("binding-build-refused");
      }
      void state.buildOriginal.then(
        () => {
          state.buildSettled = true;
          return undefined;
        },
        () => {
          state.buildSettled = true;
          state.buildRejected = true;
        },
      );
      const result = await state.clock.wait(state.buildOriginal, state.end);
      fence(state);
      state.phase = "metafile";
      compiled = validateResult(state, result, options);
      state.phase = "source_changed";
      unchanged(state);
      fence(state);
    } catch {
      let code = state.phase;
      if (state.clock.now() >= state.end) code = "deadline";
      else if (state.clock.aborted()) code = "cancelled";
      fail(state, code);
    } finally {
      if (state.buildStarted) {
        state.stopStarted = true;
        try {
          state.stopOriginal = stop();
          assert(state.stopOriginal && typeof state.stopOriginal.then === "function");
          void state.stopOriginal.then(
            () => {
              state.stopSettled = true;
              return undefined;
            },
            () => {
              state.stopSettled = true;
              state.stopRejected = true;
            },
          );
          await state.clock.wait(state.stopOriginal, state.end);
          fence(state);
        } catch {
          fail(state, "cleanup_uncertain", true);
        }
      }
    }
    if (!state.failure) {
      try {
        assert(
          compiled &&
            state.buildSettled &&
            state.stopSettled &&
            !state.buildRejected &&
            !state.stopRejected,
        );
        fence(state);
        state.phase = "output";
        guardParent(state);
        absent(state.output);
        fs.mkdirSync(state.output, { mode: 0o700 });
        captureCreatedRoot(state);
        write(state, path.join(state.output, "binding.mjs"), compiled.bytes);
        write(state, path.join(state.output, "build-expectations.json"), state.expectations);
        const bindingBytes = read(state, path.join(state.output, "binding.mjs"), 8388608),
          expectationBytes = read(state, path.join(state.output, "build-expectations.json"), 65536);
        assert(bindingBytes.equals(compiled.bytes) && expectationBytes.equals(state.expectations));
        unchanged(state);
        fence(state);
        const proof = freeze({
          schemaVersion: 1,
          kind: "rea-binding-source-proof-v1",
          moduleSha256: state.moduleRow.sha256,
          sourceRows: state.sourceRows,
          resolutionRows: state.resolutionRows,
          compiler: {
            version: "0.27.3",
            jsSha256: state.resolutionRows.find(
              (r) => r.path === "node_modules/esbuild/lib/main.js",
            ).sha256,
            nativeSha256: state.resolutionRows.find(
              (r) => r.path === "node_modules/@esbuild/darwin-arm64/bin/esbuild",
            ).sha256,
          },
          buildOptionsDigest: hash(
            Buffer.from(
              JSON.stringify({
                ...spec(state),
                absWorkingDir: "${HOST_ROOT}",
                entryPoints: ["${HOST_ROOT}/packages/desktop/rea-attestation/binding.mjs"],
                outfile: "${OUTPUT_ROOT}/binding.mjs",
              }),
            ),
          ),
          metafileSha256: compiled.metafileSha256,
          bindingSha256: hash(bindingBytes),
          buildExpectationsSha256: hash(expectationBytes),
        });
        const descriptor = Object.freeze({ schemaVersion: 1, kind: "rea-binding-build-v1" });
        state.descriptor = descriptor;
        descriptors.set(descriptor, {
          state,
          proof,
          description: freeze({
            schemaVersion: 1,
            kind: "rea-binding-build-v1",
            originalEnd: state.end,
            binding: {
              path: path.join(state.output, "binding.mjs"),
              bytes: bindingBytes.length,
              sha256: hash(bindingBytes),
            },
            expectations: {
              path: path.join(state.output, "build-expectations.json"),
              bytes: expectationBytes.length,
              sha256: hash(expectationBytes),
            },
            sourceRows: state.sourceRows,
            resolutionRows: state.resolutionRows,
            metafileSha256: compiled.metafileSha256,
            compilerPackageVersion: "0.27.3",
            compilerJsSha256: proof.compiler.jsSha256,
            compilerNativeSha256: proof.compiler.nativeSha256,
            sourceProof: proof,
            sourceProofSha256: hash(Buffer.from(JSON.stringify(proof))),
          }),
        });
        // Descriptor remains private until this final current clock/cancel fence.
        guardOutput(state);
        fence(state);
      } catch {
        state.descriptor = null;
        fail(state, state.clock.now() >= state.end ? "deadline" : state.phase, state.fds.size > 0);
      }
    }
    if (state.failure) return Object.freeze({ state: "failed", receipt: receipt(state) });
    return Object.freeze({ state: "built", descriptor: state.descriptor });
  }
  const original = run();
  void original.then(
    (value) => {
      finish(value);
      return undefined;
    },
    () => {
      fail(state, "cleanup_uncertain", true);
      finish(Object.freeze({ state: "failed", receipt: receipt(state) }));
    },
  );
  return state.execution;
}
function describeBindingBuild(descriptor, clock) {
  const data = descriptors.get(descriptor);
  assert(
    data && data.state.clockIdentity === clock && !data.state.failure,
    "binding-build-refused",
  );
  const { state, description } = data;
  try {
    fence(state);
    guardOutput(state);
    unchanged(state);
    for (const item of [description.binding, description.expectations]) {
      const bytes = read(state, item.path, 8388608);
      assert(bytes.length === item.bytes && hash(bytes) === item.sha256);
    }
    assert.deepEqual(fs.readdirSync(state.output).sort(), [
      "binding.mjs",
      "build-expectations.json",
    ]);
    fence(state);
    assert(hash(Buffer.from(JSON.stringify(data.proof))) === description.sourceProofSha256);
    guardOutput(state);
    return description;
  } catch {
    fail(state, "source_changed", state.fds.size > 0);
    throw Error("binding-build-refused");
  }
}
module.exports = { createBindingBuildPlan, executeBindingBuild, describeBindingBuild };
