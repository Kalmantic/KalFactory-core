const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  vm = require("node:vm");
const { EventEmitter } = require("node:events");
const HERE = __dirname,
  MODULE = path.join(HERE, "rea-runtime-seal.cjs");
// Reuse existing synthetic source-admission recipes; none of their historical
// test callbacks run. Actual stager/consumer/compiler/nested algorithms execute.
function testHelpers(file, names) {
  const module = { exports: {} };
  const construct = vm.runInThisContext(
    "(function(require,module,exports,__filename,__dirname){" +
      fs.readFileSync(path.join(HERE, file), "utf8") +
      "\nmodule.exports={" +
      names.join(",") +
      "};})",
  );
  construct(
    (name) => (name === "node:test" ? { test: () => {} } : require(name)),
    module,
    module.exports,
    path.join(HERE, file),
    HERE,
  );
  return module.exports;
}
const staging = testHelpers("rea-runtime-stage.test.cjs", ["setup", "binding"]);
const nesting = testHelpers("rea-nested-seal.test.cjs", ["fixture"]);
const TEAM = "W9YFTLP24W",
  ID = "app.openfactory.desktop",
  IDENTITY = "A".repeat(40);
const ROOTXML = fs.readFileSync(path.join(HERE, "../signing/entitlements.mac.plist"));
const NATIVEXML = fs.readFileSync(path.join(HERE, "../native/rea/entitlements.rea.native.plist"));
const REQUIREMENTS = Buffer.from(
  `designated => identifier "${ID}" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] /* exists */ and certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */ and certificate leaf[subject.OU] = ${TEAM}\n`,
);
function sealer(stage, io = fs, hashing = require("node:crypto")) {
  const module = { exports: {} };
  vm.runInThisContext(
    "(function(require,module,exports,__filename,__dirname){" +
      fs.readFileSync(MODULE, "utf8") +
      "\n})",
  )(
    (name) => {
      if (name === "./rea-runtime-stage.cjs") return stage;
      if (name === "node:fs") return io;
      if (name === "node:crypto") return hashing;
      return require(name);
    },
    module,
    module.exports,
    MODULE,
    HERE,
  );
  return module.exports;
}
async function fixture() {
  const f = staging.setup();
  f.input.productName = "open-Factory";
  f.input.teamId = TEAM;
  f.clock.originalEnd = 1800001;
  let instant = 1;
  f.clock.now = () => instant;
  f.advance = (value) => {
    instant = value;
  };
  const nested = nesting.fixture();
  const parent = path.join(f.scratch, "candidate");
  fs.mkdirSync(parent);
  const app = path.join(parent, "Software Factory.app");
  fs.renameSync(nested.root, app);
  fs.rmSync(path.join(app, "Contents/Resources/rea"), { recursive: true });
  const helper = path.join(
    app,
    "Contents/Frameworks/open-Factory Helper.app/Contents/MacOS/open-Factory Helper",
  );
  fs.mkdirSync(path.dirname(helper), { recursive: true });
  fs.writeFileSync(helper, "helper");
  const sources = f.selected.inspectRuntimeSources(f.input, f.clock),
    binding = await staging.binding(f, sources),
    plan = f.selected.createRuntimeStagePlan(
      { sources, binding, freshStageRoot: path.join(app, "Contents/Resources/rea") },
      f.clock,
    ),
    staged = f.selected.stageRuntime(plan);
  assert.equal(staged.state, "staged_unsealed");
  return {
    ...f,
    app,
    descriptor: staged.descriptor,
    options: { app, platform: "darwin", type: "distribution", version: "40.0.0" },
  };
}
function targetRole(target) {
  if (target.endsWith("/group-observer")) return "group";
  if (target.endsWith("/observer")) return "identity";
  if (target.endsWith("open-Factory Helper")) return "helper";
  if (target.endsWith("/Electron Framework")) return "framework";
  return "app";
}
function addPreObservationRow(mode, rootSigned, role, args, app) {
  if (mode === "pre-extra" && !rootSigned && role === "group" && args.includes("--entitlements=-"))
    fs.writeFileSync(path.join(app, "Contents/Resources/rea/unlisted.txt"), "extra");
}
function ports(f, mode = "normal") {
  const calls = [],
    sdkReceiver = {},
    sdk = {
      receiver: sdkReceiver,
      async signAsync(options) {
        assert.equal(this, sdkReceiver);
        calls.push(["sdk", options]);
        assert.equal(options.identityValidation, false);
        assert.equal(options.preAutoEntitlements, false);
        assert.equal(options.preEmbedProvisioningProfile, false);
        assert.equal(options.binaries.length, 2);
        assert.deepEqual(options.optionsForFile(f.app).additionalArguments, ["--identifier=" + ID]);
        for (const file of options.binaries) {
          assert(
            options.optionsForFile(file).entitlements.endsWith("entitlements.rea.native.plist"),
          );
          assert.equal(options.ignore(file), false);
        }
        assert(options.ignore(path.join(f.app, "Contents/Resources/rea/base/index.js")));
        if (mode === "sdk-pending") {
          f.advance(1800001);
          return new Promise(() => {});
        }
        if (mode === "sdk-reject") throw Error("SECRET_SDK");
        if (mode === "sdk-cancel") {
          f.cancel();
          return;
        }
        for (const file of options.binaries) fs.appendFileSync(file, "-signed");
        if (mode === "sdk-chmod")
          fs.chmodSync(path.join(f.app, "Contents/Resources/rea/base/index.js"), 0o700);
      },
    };
  let rootSigned = false,
    toolCount = 0;
  function spawnOriginal(command, args, opts) {
    assert.equal(command, "/usr/bin/codesign");
    assert.equal(opts.shell, false);
    assert.equal(opts.cwd, path.join(path.dirname(f.app), ".rea-runtime-seal"));
    calls.push(["tool", args]);
    toolCount++;
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = new EventEmitter();
    child.stdin.writableEnded = false;
    child.stdin.end = () => {
      child.stdin.writableEnded = true;
      if (mode === "unclosed") {
        f.advance(1800001);
        return;
      }
      queueMicrotask(() => {
        const role = targetRole(args.at(-1));
        let out = Buffer.alloc(0),
          err = Buffer.alloc(0);
        if (args.includes("--force")) {
          assert(args.includes("--requirements=" + path.join(opts.cwd, "requirements-source.txt")));
          assert(
            fs.readFileSync(path.join(opts.cwd, "requirements-source.txt")).equals(REQUIREMENTS),
          );
          assert(args.includes("--sign=" + IDENTITY));
          assert(!args.includes("--deep"));
          rootSigned = true;
          fs.appendFileSync(path.join(f.app, "Contents/MacOS/open-Factory"), "-final");
          fs.appendFileSync(path.join(f.app, "Contents/_CodeSignature/CodeResources"), "-final");
        } else if (args.includes("--verbose=4")) {
          let letter = "c";
          if (role === "app") letter = rootSigned ? "b" : "a";
          const cdhash = letter.repeat(40);
          err = Buffer.from(
            `Identifier=${ID}\nCodeDirectory v=20500 size=99 flags=0x10000(runtime) hashes=2+7 location=embedded\nAuthority=Fixture\nTeamIdentifier=${TEAM}\nCDHash=${cdhash}\nRuntime Version=14.4.0\nInternal requirements count=1 size=88\n`,
          );
          if (mode === "bad-policy" && rootSigned)
            err = Buffer.from(err.toString().replace("14.4.0", "14.5.0"));
        } else if (args.includes("--entitlements=-"))
          out = role === "identity" || role === "group" ? NATIVEXML : ROOTXML;
        else if (args.includes("--requirements=-")) out = REQUIREMENTS;
        else {
          assert(args.includes("--verify"));
          assert(args.some((a) => a.startsWith("--test-requirement==")));
        }
        addPreObservationRow(mode, rootSigned, role, args, f.app);
        if (mode === "cap" && toolCount === 1) out = Buffer.alloc(65537);
        if (out.length) child.stdout.emit("data", out);
        if (err.length) child.stderr.emit("data", err);
        if (mode === "epipe" && toolCount === 1) child.stdin.emit("error", Error("SECRET_EPIPE"));
        child.stdout.emit("end");
        child.stderr.emit("end");
        child.emit("exit", 0, null);
        child.emit("close", 0, null);
      });
    };
    return child;
  }
  return { trusted: { sdk, spawnOriginal }, calls };
}
const input = (f) => ({
  stageDescriptor: f.descriptor,
  appRoot: f.app,
  builderSignOptions: f.options,
  privateIdentity: IDENTITY,
});
test("actual consumer/parsers/nested compose one SDK transaction and 32 fixed owned operations", async () => {
  const f = await fixture();
  try {
    const api = sealer(f.selected),
      p = ports(f);
    let delegated = false;
    f.options.ignore = function (file) {
      assert.equal(this, f.options);
      delegated = true;
      return file.endsWith(".kext");
    };
    f.options.optionsForFile = function () {
      assert.equal(this, f.options);
      return { hardenedRuntime: true };
    };
    const lease = api.startRuntimeSeal(input(f), f.clock, p.trusted);
    assert.equal(api.startRuntimeSeal(input(f), f.clock, p.trusted), lease);
    const result = await lease.completion;
    assert.equal(result.state, "sealed", JSON.stringify(result));
    assert.equal(result.proof.tools.length, 32);
    assert.equal(p.calls.filter((c) => c[0] === "sdk").length, 1);
    assert.equal(result.proof.sdk.allOriginalSignerChildrenProved, false);
    assert.equal(result.proof.sdk.rejection.status, "absent");
    assert(
      !fs.existsSync(
        path.join(path.dirname(f.app), ".rea-runtime-seal/sdk-rejection.private.json"),
      ),
    );
    assert(result.proof.signedRoles.post.app.sha256);
    assert.equal(result.proof.tools.filter((r) => r.operation === "sign").length, 1);
    assert(!JSON.stringify(result).includes(IDENTITY));
    assert(!JSON.stringify(result).includes("designated =>"));
    assert(fs.existsSync(path.join(f.app, "Contents/Resources/rea/runtime-manifest.json")));
    const sdk = p.calls[0][1];
    assert.equal(sdk.ignore("/fixed.kext"), true);
    sdk.optionsForFile("/fixed/helper");
    assert(delegated);
    for (const [, args] of p.calls.filter((c) => c[0] === "tool")) {
      assert.equal(args.filter((a) => !a.startsWith("--")).length, 1);
      assert.equal(args.at(-1).startsWith(f.app), true);
      assert(!args.includes("--requirements"));
      assert(!args.includes("--entitlements"));
      assert(!args.includes("--sign"));
    }
  } finally {
    f.clean();
  }
});
for (const mode of ["sdk-reject", "sdk-cancel", "cap", "epipe", "bad-policy"])
  test("retained " + mode + " failure stops and preserves closed failure evidence", async () => {
    const f = await fixture();
    try {
      const p = ports(f, mode),
        api = sealer(f.selected),
        r = await api.startRuntimeSeal(input(f), f.clock, p.trusted).completion;
      assert.equal(r.state, "failed", JSON.stringify(r));
      assert(!JSON.stringify(r).includes("SECRET"));
      assert.equal(p.calls.filter((c) => c[0] === "sdk").length, 1);
      if (mode.startsWith("sdk")) {
        assert.equal(r.proof.tools.length, 0);
        assert(!fs.existsSync(path.join(f.app, "Contents/Resources/rea/runtime-manifest.json")));
      }
      if (mode === "epipe") assert(r.proof.tools[0].closed);
      assert.equal(
        api.startRuntimeSeal(input(f), f.clock, p.trusted).completion instanceof Promise,
        true,
      );
    } finally {
      f.clean();
    }
  });
test("unbranded and wrong-clock stages refuse before SDK or owned spawn", async () => {
  const api = sealer(require("./rea-runtime-stage.cjs"));
  let calls = 0;
  const f = await fixture();
  try {
    const p = {
      sdk: {
        receiver: null,
        signAsync() {
          calls++;
          return Promise.resolve();
        },
      },
      spawnOriginal() {
        calls++;
        throw Error();
      },
    };
    const a = await api.startRuntimeSeal({ ...input(f), stageDescriptor: {} }, f.clock, p)
      .completion;
    assert.equal(a.state, "failed");
    const b = await sealer(f.selected).startRuntimeSeal(input(f), { ...f.clock }, p).completion;
    assert.equal(b.state, "failed");
    assert.equal(calls, 0);
  } finally {
    f.clean();
  }
});
test("existing sibling job is quarantined and never reused", async () => {
  const f = await fixture();
  try {
    fs.mkdirSync(path.join(path.dirname(f.app), ".rea-runtime-seal"));
    const p = ports(f),
      r = await sealer(f.selected).startRuntimeSeal(input(f), f.clock, p.trusted).completion;
    assert.equal(r.state, "failed");
    assert.equal(p.calls.length, 0);
  } finally {
    f.clean();
  }
});
test("builder primitives and methods are snapshotted synchronously before caller mutation", async () => {
  const f = await fixture();
  try {
    const p = ports(f),
      api = sealer(f.selected),
      lease = api.startRuntimeSeal(input(f), f.clock, p.trusted);
    f.options.version = "changed-after-start";
    p.trusted.sdk.signAsync = () => {
      throw Error("replacement");
    };
    const result = await lease.completion;
    assert.equal(result.state, "sealed", JSON.stringify(result));
    assert.equal(p.calls[0][1].version, "40.0.0");
  } finally {
    f.clean();
  }
});
for (const mode of ["sdk-pending", "unclosed"])
  test(
    mode + " retains unknown original under original end and never issues manifest",
    async () => {
      const f = await fixture();
      try {
        const p = ports(f, mode),
          r = await sealer(f.selected).startRuntimeSeal(input(f), f.clock, p.trusted).completion;
        assert.equal(r.state, "failed");
        assert.equal(r.cleanupIncomplete, true);
        assert.equal(r.quarantined, true);
        assert(!fs.existsSync(path.join(f.app, "Contents/Resources/rea/runtime-manifest.json")));
        if (mode === "sdk-pending") assert.equal(r.proof.sdk.settled, false);
        else assert.equal(r.proof.tools[0].closed, false);
      } finally {
        f.clean();
      }
    },
  );
test("final proof close uncertainty cannot return sealed despite persisted candidate bytes", async () => {
  const f = await fixture();
  let fd = null,
    faulted = false;
  const io = {
    ...fs,
    openSync(file, ...args) {
      const value = fs.openSync(file, ...args);
      if (file === path.join(path.dirname(f.app), ".rea-runtime-seal/proof.json")) fd = value;
      return value;
    },
    closeSync(value) {
      fs.closeSync(value);
      if (value === fd && !faulted) {
        faulted = true;
        throw Error("SECRET_CLOSE");
      }
    },
  };
  try {
    const p = ports(f),
      r = await sealer(f.selected, io).startRuntimeSeal(input(f), f.clock, p.trusted).completion;
    assert(faulted);
    assert.equal(r.state, "failed");
    assert.equal(r.cleanupIncomplete, true);
    assert(!JSON.stringify(r).includes("SECRET"));
  } finally {
    f.clean();
  }
});
test("unsupported global signing overrides and foreign identity refuse before consumption or SDK", async () => {
  for (const options of [
    { requirements: "custom" },
    { provisioningProfile: "foreign" },
    { identity: "B".repeat(40) },
  ]) {
    const f = await fixture();
    try {
      Object.assign(f.options, options);
      const p = ports(f),
        r = await sealer(f.selected).startRuntimeSeal(input(f), f.clock, p.trusted).completion;
      assert.equal(r.state, "failed");
      assert.equal(p.calls.length, 0);
      assert(!fs.existsSync(path.join(path.dirname(f.app), ".rea-runtime-seal")));
    } finally {
      f.clean();
    }
  }
});
test("row added during preobservations is refused before manifest or root seal", async () => {
  const f = await fixture();
  try {
    const p = ports(f, "pre-extra"),
      r = await sealer(f.selected).startRuntimeSeal(input(f), f.clock, p.trusted).completion;
    assert.equal(r.state, "failed");
    assert(!fs.existsSync(path.join(f.app, "Contents/Resources/rea/runtime-manifest.json")));
    assert.equal(r.proof.tools.filter((row) => row.operation === "sign").length, 0);
  } finally {
    f.clean();
  }
});
test("actual builder own default signing fields are accepted with closed SDK policy", async () => {
  const f = await fixture();
  try {
    Object.assign(f.options, {
      identityValidation: false,
      strictVerify: undefined,
      preAutoEntitlements: undefined,
      provisioningProfile: undefined,
    });
    const p = ports(f),
      r = await sealer(f.selected).startRuntimeSeal(input(f), f.clock, p.trusted).completion;
    assert.equal(r.state, "sealed", JSON.stringify(r));
    const sdk = p.calls[0][1];
    assert.equal(sdk.identityValidation, false);
    assert.equal(sdk.strictVerify, true);
    assert.equal(sdk.preAutoEntitlements, false);
    assert.equal(sdk.provisioningProfile, undefined);
  } finally {
    f.clean();
  }
});
for (const unsafe of [
  { identityValidation: true },
  { strictVerify: false },
  { preAutoEntitlements: true },
  { provisioningProfile: "/foreign/profile" },
])
  test("unsafe explicit builder option refuses " + Object.keys(unsafe)[0], async () => {
    const f = await fixture();
    try {
      Object.assign(f.options, unsafe);
      const p = ports(f),
        r = await sealer(f.selected).startRuntimeSeal(input(f), f.clock, p.trusted).completion;
      assert.equal(r.state, "failed");
      assert.equal(p.calls.length, 0);
    } finally {
      f.clean();
    }
  });
test("hash setup refusal cannot strand an already acquired original FD", async () => {
  const f = await fixture();
  const opened = new Set();
  let acquired = 0,
    closed = 0,
    faulted = false;
  const io = {
    ...fs,
    openSync(...args) {
      const fd = fs.openSync(...args);
      opened.add(fd);
      acquired++;
      return fd;
    },
    closeSync(fd) {
      fs.closeSync(fd);
      opened.delete(fd);
      closed++;
    },
  };
  const hashing = {
    ...require("node:crypto"),
    createHash() {
      faulted = true;
      throw Error("SECRET_HASH_SETUP");
    },
  };
  try {
    const p = ports(f),
      r = await sealer(f.selected, io, hashing).startRuntimeSeal(input(f), f.clock, p.trusted)
        .completion;
    assert(faulted);
    assert.equal(r.state, "failed");
    assert.equal(opened.size, 0);
    assert.equal(acquired, closed);
    assert.equal(p.calls.length, 0);
    assert(!JSON.stringify(r).includes("SECRET"));
  } finally {
    for (const fd of opened) fs.closeSync(fd);
    f.clean();
  }
});
test("SDK changing non-native REA data executable mode refuses before observations or manifest", async () => {
  const f = await fixture();
  try {
    const p = ports(f, "sdk-chmod"),
      r = await sealer(f.selected).startRuntimeSeal(input(f), f.clock, p.trusted).completion;
    assert.equal(r.state, "failed");
    assert.equal(r.proof.tools.length, 0);
    assert(!fs.existsSync(path.join(f.app, "Contents/Resources/rea/runtime-manifest.json")));
  } finally {
    f.clean();
  }
});

test("SDK rejection own-data is private, exact and bounded", async () => {
  const f = await fixture();
  try {
    const p = ports(f),
      error = { message: "PRIVATE_SENTINEL", stack: "PRIVATE_STACK" };
    error.stderr = "PRIVATE_STDERR";
    error.code = "ENOENT";
    error.exitCode = 7;
    p.trusted.sdk.signAsync = () => Promise.reject(error);
    const r = await sealer(f.selected).startRuntimeSeal(input(f), f.clock, p.trusted).completion;
    assert.equal(r.proof.code, "sdk_sign_failed");
    assert.equal(r.proof.sdk.rejection.status, "stored");
    assert.equal(r.proof.sdk.rejection.codeClass, "enoent");
    assert.equal(r.proof.sdk.rejection.exitCode, 7);
    const file = path.join(path.dirname(f.app), ".rea-runtime-seal/sdk-rejection.private.json");
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(saved.message, error.message);
    assert.equal(saved.stack, error.stack);
    assert.equal(saved.stderr, error.stderr);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert(!JSON.stringify(r).includes("PRIVATE_"));
    assert.equal(r.proof.sdk.settled, true);
  } finally {
    f.clean();
  }
});

for (const kind of ["getter", "proxy", "oversize", "write-failure"])
  test("SDK rejection capture safely handles " + kind, async () => {
    const f = await fixture();
    try {
      let touched = 0;
      let error = { message: "PRIVATE_SENTINEL", stderr: "PRIVATE_STDERR" };
      if (kind === "getter")
        Object.defineProperty(error, "stack", {
          get() {
            touched++;
            throw Error("PRIVATE_GETTER");
          },
        });
      if (kind === "proxy")
        error = new Proxy(error, {
          getOwnPropertyDescriptor() {
            touched++;
            throw Error("PRIVATE_TRAP");
          },
        });
      if (kind === "oversize") error.stderr = "x".repeat(65536);
      const io = Object.create(fs);
      if (kind === "write-failure")
        io.openSync = (file, ...args) => {
          if (String(file).endsWith("sdk-rejection.private.json")) throw Error("PRIVATE_WRITE");
          return fs.openSync(file, ...args);
        };
      const p = ports(f);
      p.trusted.sdk.signAsync = () => Promise.reject(error);
      const r = await sealer(f.selected, io).startRuntimeSeal(input(f), f.clock, p.trusted)
        .completion;
      assert.equal(r.code, "sdk_sign_failed");
      assert.equal(r.proof.sdk.settled, true);
      let expectedStatus = "refused";
      if (kind === "write-failure") expectedStatus = "write_failed";
      else if (kind === "getter") expectedStatus = "stored";
      assert.equal(r.proof.sdk.rejection.status, expectedStatus);
      if (kind === "getter") {
        const saved = JSON.parse(
          fs.readFileSync(
            path.join(path.dirname(f.app), ".rea-runtime-seal/sdk-rejection.private.json"),
            "utf8",
          ),
        );
        assert.deepEqual(saved, { message: "PRIVATE_SENTINEL", stderr: "PRIVATE_STDERR" });
        assert.equal(r.proof.sdk.rejection.omittedAccessor, true);
      }
      assert.equal(r.cleanupIncomplete, kind === "write-failure");
      assert(!JSON.stringify(r).includes("PRIVATE_"));
      assert.equal(touched, kind === "proxy" ? 1 : 0);
    } finally {
      f.clean();
    }
  });

for (const exitCode of [255, 256, -1])
  test("SDK public exit-code boundary " + exitCode, async () => {
    const f = await fixture();
    try {
      const p = ports(f);
      p.trusted.sdk.signAsync = () => Promise.reject({ message: "PRIVATE_STATUS", exitCode });
      const result = await sealer(f.selected).startRuntimeSeal(input(f), f.clock, p.trusted)
        .completion;
      assert.equal(result.code, "sdk_sign_failed");
      assert.equal(result.proof.sdk.rejection.status, "stored");
      assert.equal(result.proof.sdk.rejection.exitCode, exitCode === 255 ? 255 : null);
      const saved = JSON.parse(
        fs.readFileSync(
          path.join(path.dirname(f.app), ".rea-runtime-seal/sdk-rejection.private.json"),
          "utf8",
        ),
      );
      assert.equal(saved.exitCode, exitCode);
    } finally {
      f.clean();
    }
  });
