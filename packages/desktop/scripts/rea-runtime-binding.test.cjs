const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const vm = require("node:vm");
const { test } = require("node:test");
const api = require("./rea-runtime-binding.cjs");
const { fixture } = require("../rea-runtime/test-fixture.mjs");
const HOST = path.resolve(__dirname, "../../..");
const MODULE = path.join(__dirname, "rea-runtime-binding.cjs");
const INPUTS = [
  "packages/desktop/rea-attestation/binding.mjs",
  "packages/desktop/rea-attestation/binding-core.mjs",
  "packages/desktop/rea-attestation/expectations.mjs",
  "packages/desktop/rea-attestation/signatures.mjs",
  "packages/desktop/rea-attestation/entitlements.mjs",
  "packages/desktop/src/daemon/rea-runtime.ts",
  "packages/desktop/rea-runtime/protocol.mjs",
  ...["conventions.js", "dom-parser.js", "dom.js", "entities.js", "index.js", "sax.js"].map(
    (n) => "node_modules/@xmldom/xmldom/lib/" + n,
  ),
];
function setup(selected = api) {
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "rea-binding-test-"));
  const { manifest } = fixture();
  manifest.patches.forEach((p, i) => {
    p.path =
      "node_modules/rea-agents/" +
      [
        "dist/application/javascript/JavaScriptApplicationService.js",
        "dist/application/javascript/JavaScriptArtifactReconstruction.js",
        "dist/artifacts/javascript/JavaScriptSourceAnalysis.js",
        "dist/javascript/analysis/JavaScriptAnalysisWorker.js",
      ][i];
  });
  const expectations = {
    schemaVersion: 1,
    bindingVersion: "runtime-binding-v1",
    profileVersion: "owned-static-attestation-v2",
    productName: "App",
    teamId: "TEAM123",
    upstream: manifest.upstream,
    patches: manifest.patches,
    runnerSourceInventorySha256: manifest.runner.sourceInventorySha256,
    native: manifest.native.map((n) => ({
      role: n.role,
      sourceTreeSha256: n.sourceTreeSha256,
      buildMetadataSha256: n.buildMetadataSha256,
    })),
    entitlementsCanonicalization: "rea-entitlements-json-v1",
    attestationPolicy: "apple-anchor-ou-v1",
    budgetPolicy: "parent39-child39-v1",
    parentBootstrapPolicy: "owned-root1-plus-parent39-v1",
  };
  let now = 1000,
    aborted = false,
    builds = 0,
    stops = 0;
  const clock = {
    originalEnd: 91000,
    now: () => now,
    aborted: () => aborted,
    wait: async (p, end) => {
      assert(now < end);
      return await p;
    },
  };
  const input = { freshOutputRoot: path.join(scratch, "binding"), buildExpectations: expectations };
  let options;
  const compiler = {
    build: async (supplied) => {
      builds++;
      options = supplied;
      return output(supplied);
    },
    stop: async () => {
      stops++;
    },
  };
  return {
    selected,
    scratch,
    input,
    expectations,
    clock,
    compiler,
    plan: () => selected.createBindingBuildPlan(input, clock),
    options: () => options,
    builds: () => builds,
    stops: () => stops,
    setClock: (n) => {
      now = n;
    },
    cancel: () => {
      aborted = true;
    },
    clean: () => fs.rmSync(scratch, { recursive: true, force: true }),
  };
}
function output(options) {
  const bytes = Buffer.from(
    'export const bindingVersion="runtime-binding-v1";export function createParentSession(){throw Error("uninvoked")}export function createSession(){throw Error("uninvoked")}\n',
  );
  const inputs = Object.fromEntries(
    INPUTS.map((p) => [
      p,
      {
        bytes: fs.statSync(path.join(HOST, p)).size,
        imports: [],
        format: p.includes("node_modules/") ? "cjs" : "esm",
      },
    ]),
  );
  return {
    errors: [],
    warnings: [],
    outputFiles: [{ path: options.outfile, contents: bytes }],
    metafile: {
      inputs,
      outputs: {
        [path.relative(options.absWorkingDir, options.outfile).split(path.sep).join("/")]: {
          bytes: bytes.length,
          inputs: Object.fromEntries(INPUTS.map((p) => [p, { bytesInOutput: 1 }])),
          imports: [
            ...Array(4).fill("node:assert/strict"),
            ...Array(4).fill("node:crypto"),
            ...Array(3).fill("node:path"),
            "node:fs",
            "node:fs/promises",
          ].map((name) => ({ path: name, kind: "import-statement", external: true })),
          exports: ["bindingVersion", "createParentSession", "createSession"],
          entryPoint: "packages/desktop/rea-attestation/binding.mjs",
        },
      },
    },
  };
}
// Test-only CommonJS constructor: evaluate UNCHANGED compiler source in this realm,
// replacing only the fs dependency. No global monkeypatch, export rewrite, esbuild or source copies.
function withFS(replacement) {
  const localModule = { exports: {} };
  const factory = vm.runInThisContext(
    "(function(require,module,exports,__filename,__dirname){\n" +
      fs.readFileSync(MODULE, "utf8") +
      "\n})",
    { filename: MODULE },
  );
  factory(
    (name) => (name === "node:fs" ? replacement : require(name)),
    localModule,
    localModule.exports,
    MODULE,
    __dirname,
  );
  return localModule.exports;
}
test("R30 pinned signature source matches reviewed host bytes", async () => {
  const f = setup();
  try {
    const signature = fs.readFileSync(
      path.join(HOST, "packages/desktop/rea-attestation/signatures.mjs"),
    );
    assert.equal(signature.length, 19418);
    assert.equal(
      require("node:crypto").createHash("sha256").update(signature).digest("hex"),
      "57ff04812263c355c8d1131d65fb043fb383db30e2bd65099be2176bc2a52758",
    );
    const plan = f.plan();
    assert.equal(plan.admitted, true);
    const result = await api.executeBindingBuild(plan, f.compiler);
    assert.equal(result.state, "built");
    const description = api.describeBindingBuild(result.descriptor, f.clock);
    assert.deepEqual(
      description.sourceRows.find(
        (row) => row.path === "packages/desktop/rea-attestation/signatures.mjs",
      ),
      {
        path: "packages/desktop/rea-attestation/signatures.mjs",
        bytes: 19418,
        sha256: "57ff04812263c355c8d1131d65fb043fb383db30e2bd65099be2176bc2a52758",
      },
    );
    assert.equal(f.builds(), 1);
    assert.equal(f.stops(), 1);
  } finally {
    f.clean();
  }
});
test("one fake SDK build+stop, fixed options,13-source proof and exact two fresh outputs", async () => {
  const f = setup();
  try {
    const plan = f.plan();
    assert(plan.admitted);
    const first = api.executeBindingBuild(plan, f.compiler);
    assert.equal(api.executeBindingBuild(plan, f.compiler), first);
    const result = await first;
    assert.equal(result.state, "built");
    assert.equal(f.builds(), 1);
    assert.equal(f.stops(), 1);
    const d = api.describeBindingBuild(result.descriptor, f.clock);
    assert.equal(d.sourceRows.length, 13);
    assert.equal(d.compilerPackageVersion, "0.27.3");
    assert.deepEqual(fs.readdirSync(f.input.freshOutputRoot).sort(), [
      "binding.mjs",
      "build-expectations.json",
    ]);
    assert.equal(f.options().write, false);
    assert.equal(f.options().bundle, true);
    assert.equal(f.options().absWorkingDir, HOST);
    assert.deepEqual(f.options().external, ["node:*"]);
    assert(Object.isFrozen(d));
    f.setClock(91000);
    assert.throws(() => api.describeBindingBuild(result.descriptor, f.clock));
    assert.equal(f.builds(), 1);
    assert.equal(f.stops(), 1);
  } finally {
    f.clean();
  }
});
test("metafile/output boundary rejects extra inputs, imports, counts, warnings and namespace drift", async () => {
  const changes = [
    (r) => {
      r.metafile.inputs["outside.js"] = { bytes: 1, imports: [] };
    },
    (r) => {
      delete r.metafile.inputs[INPUTS[0]];
    },
    (r) => {
      r.metafile.inputs[INPUTS[0]].imports = [{ path: "/outside", kind: "import-statement" }];
    },
    (r) => {
      r.metafile.inputs[INPUTS[0]].imports = [
        { path: "bad-package", kind: "require-call", external: true },
      ];
    },
    (r) => {
      r.metafile.inputs[INPUTS[0]].imports = Array.from({ length: 33 }, (_, i) => ({
        path: "x" + i,
        kind: "import-statement",
      }));
    },
    (r) => {
      Object.values(r.metafile.outputs)[0].imports = Array.from({ length: 6 }, () => ({
        path: "node:fs",
        kind: "import-statement",
        external: true,
      }));
    },
    (r) => {
      r.outputFiles.push(r.outputFiles[0]);
    },
    (r) => {
      r.outputFiles[0].contents = Buffer.alloc(8388609);
    },
    (r) => {
      Object.values(r.metafile.outputs)[0].exports.push("extra");
    },
    (r) => {
      Object.values(r.metafile.outputs)[0].entryPoint = "different.js";
    },
    (r) => {
      r.warnings.push({ text: "SECRET-WARNING" });
    },
    (r) => {
      r.errors.push({ text: "SECRET-ERROR" });
    },
  ];
  for (const mutate of changes) {
    const f = setup();
    try {
      const original = f.compiler.build;
      f.compiler.build = async (options) => {
        const r = await original(options);
        mutate(r);
        return r;
      };
      const result = await api.executeBindingBuild(f.plan(), f.compiler);
      assert.equal(result.state, "failed");
      assert.equal(f.stops(), 1);
      assert.equal(fs.existsSync(f.input.freshOutputRoot), false);
      assert(!JSON.stringify(result).includes("SECRET"));
    } finally {
      f.clean();
    }
  }
});
test("output external imports require exact pinned multiset while input imports remain unique", async () => {
  const mutations = [
    (rows) => rows.pop(),
    (rows) => rows.push({ ...rows[0] }),
    (rows) => {
      rows[0].path = "node:crypto";
    },
    (rows) => {
      rows[0].path = "node:os";
    },
    (rows) => {
      rows[0].kind = "require-call";
    },
    (rows) => {
      rows[0].external = false;
    },
    (rows) => {
      delete rows[0].external;
    },
    (rows) => {
      rows[0].original = "node:assert/strict";
    },
    (rows) => {
      rows[0].extra = true;
    },
    (_rows, result) => {
      result.metafile.inputs[INPUTS[0]].imports = [
        { path: "node:crypto", kind: "import-statement", external: true },
        { path: "node:crypto", kind: "import-statement", external: true },
      ];
    },
  ];
  for (const mutate of [...mutations, (rows) => rows.reverse()]) {
    const f = setup();
    try {
      const build = f.compiler.build;
      f.compiler.build = async (options) => {
        const result = await build(options);
        mutate(Object.values(result.metafile.outputs)[0].imports, result);
        return result;
      };
      const result = await api.executeBindingBuild(f.plan(), f.compiler);
      const accepted = !mutations.includes(mutate);
      assert.equal(result.state, accepted ? "built" : "failed");
      assert.equal(f.stops(), 1);
      assert.equal(fs.existsSync(f.input.freshOutputRoot), accepted);
    } finally {
      f.clean();
    }
  }
});
test("only exact derived relative metafile key is accepted; output file path remains absolute", async () => {
  const variants = [
    (key, absolute) => absolute,
    (key) => key + ".sibling",
    (key) => "../" + key,
    (key) => "./" + key,
    (key) => key.replace("/", "//"),
    (key) => key,
    (key) => key,
  ];
  for (const [index, variant] of variants.entries()) {
    const f = setup();
    try {
      const build = f.compiler.build;
      f.compiler.build = async (options) => {
        const result = await build(options);
        const [key] = Object.keys(result.metafile.outputs);
        assert.equal(
          key,
          path.relative(options.absWorkingDir, options.outfile).split(path.sep).join("/"),
        );
        assert(!path.isAbsolute(key));
        const metadataOutput = result.metafile.outputs[key];
        delete result.metafile.outputs[key];
        result.metafile.outputs[variant(key, options.outfile)] = metadataOutput;
        if (index === 5) result.metafile.outputs[key + ".second"] = metadataOutput;
        if (index === 6) result.outputFiles[0].path = key;
        return result;
      };
      const result = await api.executeBindingBuild(f.plan(), f.compiler);
      assert.equal(result.state, "failed");
      assert.equal(result.receipt.failure, "metafile");
      assert.equal(f.stops(), 1);
      assert.equal(fs.existsSync(f.input.freshOutputRoot), false);
    } finally {
      f.clean();
    }
  }
});
test("receiver/function snapshots, synchronous build throw consumes the only attempt and stops once", async () => {
  const f = setup();
  try {
    let builds = 0,
      stops = 0;
    const compiler = {
      build() {
        assert.equal(this, compiler);
        builds++;
        throw Error("SECRET");
      },
      async stop() {
        assert.equal(this, compiler);
        stops++;
      },
    };
    const plan = f.plan(),
      original = api.executeBindingBuild(plan, compiler);
    compiler.build = () => {
      throw Error("replacement");
    };
    compiler.stop = () => {
      throw Error("replacement");
    };
    const result = await original;
    assert.equal(result.state, "failed");
    assert.equal(result.receipt.incomplete, true);
    assert.equal(api.executeBindingBuild(plan, compiler), original);
    assert.equal(builds, 1);
    assert.equal(stops, 1);
    assert(!JSON.stringify(result).includes("SECRET"));
  } finally {
    f.clean();
  }
});
test("work deadline after a resolved build still refuses output and stops; late build remains incomplete", async () => {
  for (const pending of [false, true]) {
    const f = setup();
    try {
      let release;
      const build = new Promise((resolve) => {
        release = resolve;
      });
      const real = f.compiler.build;
      f.compiler.build = async (options) => {
        if (pending) return build;
        const r = await real(options);
        f.setClock(91000);
        return r;
      };
      const normal = f.clock.wait;
      f.clock.wait = async (p, end) => {
        if (pending && !f.stops()) {
          f.setClock(end);
          throw Error("deadline");
        }
        return normal(p, end);
      };
      const result = await api.executeBindingBuild(f.plan(), f.compiler);
      assert.equal(result.state, "failed");
      assert.equal(f.stops(), 1);
      assert.equal(fs.existsSync(f.input.freshOutputRoot), false);
      if (pending) {
        assert.equal(result.receipt.incomplete, true);
        release({});
        await build;
      }
    } finally {
      f.clean();
    }
  }
});
test("stop failure refuses otherwise valid output; no retry or renewed cleanup clock", async () => {
  const f = setup();
  try {
    let stops = 0;
    f.compiler.stop = async () => {
      stops++;
      throw Error("SECRET");
    };
    const plan = f.plan(),
      result = await api.executeBindingBuild(plan, f.compiler);
    assert.equal(result.state, "failed");
    assert.equal(result.receipt.incomplete, true);
    assert.equal(stops, 1);
    assert.equal(fs.existsSync(f.input.freshOutputRoot), false);
    await api.executeBindingBuild(plan, f.compiler);
    assert.equal(stops, 1);
  } finally {
    f.clean();
  }
});
test("source original close error returns refused branded plan with sticky incomplete and zero compiler calls", async () => {
  let targetFD = null,
    done = false;
  const wrapped = {
    ...fs,
    openSync(...args) {
      const fd = fs.openSync(...args);
      if (!done && args[0] === path.join(HOST, INPUTS[0])) targetFD = fd;
      return fd;
    },
    closeSync(fd) {
      fs.closeSync(fd);
      if (fd === targetFD && !done) {
        done = true;
        throw Error("SECRET-CLOSE");
      }
    },
  };
  const selected = withFS(wrapped),
    f = setup(selected);
  try {
    const plan = f.plan();
    assert.equal(plan.admitted, false);
    const result = await selected.executeBindingBuild(plan, f.compiler);
    assert.equal(result.state, "failed");
    assert.equal(result.receipt.incomplete, true);
    assert.equal(f.builds(), 0);
    assert.equal(f.stops(), 0);
    assert(!JSON.stringify(result).includes("SECRET"));
  } finally {
    f.clean();
  }
});
test("fresh/disjoint/linked output parent and preexisting destination refuse without compilation", async () => {
  for (const mode of ["existing", "link", "source"]) {
    const f = setup();
    try {
      if (mode === "existing") fs.mkdirSync(f.input.freshOutputRoot);
      if (mode === "link") {
        fs.symlinkSync(f.scratch, path.join(f.scratch, "link"));
        f.input.freshOutputRoot = path.join(f.scratch, "link", "out");
      }
      if (mode === "source")
        f.input.freshOutputRoot = path.join(HOST, "owned-test-output-must-never-exist");
      const plan = f.plan();
      assert.equal(plan.admitted, false);
      assert.equal((await api.executeBindingBuild(plan, f.compiler)).state, "failed");
      assert.equal(f.builds(), 0);
    } finally {
      f.clean();
    }
  }
});
test("compiler alias is pair-only: missing path, third link and post-read inode drift refuse", async () => {
  const alias = path.join(HOST, "node_modules/esbuild/bin/esbuild");
  for (const mode of ["missing", "third", "drift"]) {
    let calls = 0;
    const wrapped = {
      ...fs,
      lstatSync(file, ...args) {
        if (file === alias) {
          calls++;
          if (mode === "missing") throw Object.assign(Error("missing"), { code: "ENOENT" });
          const actual = fs.lstatSync(file, ...args);
          if (mode === "third" || (mode === "drift" && calls >= 3))
            return Object.assign(
              Object.create(Object.getPrototypeOf(actual)),
              actual,
              mode === "third" ? { nlink: 3 } : { ino: actual.ino + 1 },
            );
          return actual;
        }
        return fs.lstatSync(file, ...args);
      },
    };
    const selected = withFS(wrapped),
      f = setup(selected);
    try {
      const plan = f.plan();
      assert.equal(plan.admitted, false);
      assert.equal((await selected.executeBindingBuild(plan, f.compiler)).state, "failed");
      assert.equal(f.builds(), 0);
    } finally {
      f.clean();
    }
  }
});
test("virtual source drift after build refuses output without changing product source files", async () => {
  const target = path.join(HOST, INPUTS[0]);
  let changed = false;
  const originals = new Map();
  const wrapped = {
    ...fs,
    openSync(file, ...args) {
      const fd = fs.openSync(file, ...args);
      originals.set(fd, file);
      return fd;
    },
    readSync(fd, buffer, offset, length, position) {
      const n = fs.readSync(fd, buffer, offset, length, position);
      if (changed && originals.get(fd) === target && n > 0) buffer[offset] ^= 1;
      return n;
    },
    closeSync(fd) {
      originals.delete(fd);
      return fs.closeSync(fd);
    },
  };
  const selected = withFS(wrapped),
    f = setup(selected);
  try {
    const plan = f.plan(),
      build = f.compiler.build;
    f.compiler.build = async (options) => {
      const result = await build(options);
      changed = true;
      return result;
    };
    const result = await selected.executeBindingBuild(plan, f.compiler);
    assert.equal(result.state, "failed");
    assert.equal(result.receipt.failure, "source_changed");
    assert.equal(f.stops(), 1);
    assert.equal(fs.existsSync(f.input.freshOutputRoot), false);
  } finally {
    f.clean();
  }
});
test("output original close error remains incomplete with retained partial tree", async () => {
  const originals = new Map();
  let fired = false;
  const wrapped = {
    ...fs,
    openSync(file, ...args) {
      const fd = fs.openSync(file, ...args);
      originals.set(fd, {
        file,
        write: typeof args[0] === "number" && (args[0] & fs.constants.O_WRONLY) !== 0,
      });
      return fd;
    },
    closeSync(fd) {
      const file = originals.get(fd);
      originals.delete(fd);
      fs.closeSync(fd);
      if (!fired && file?.write && file.file.endsWith("/binding/binding.mjs")) {
        fired = true;
        throw Error("SECRET-OUTPUT-CLOSE");
      }
    },
  };
  const selected = withFS(wrapped),
    f = setup(selected);
  try {
    const result = await selected.executeBindingBuild(f.plan(), f.compiler);
    assert.equal(result.state, "failed");
    assert.equal(result.receipt.incomplete, true);
    assert.equal(f.stops(), 1);
    assert.equal(fs.existsSync(f.input.freshOutputRoot), true);
    assert(!JSON.stringify(result).includes("SECRET"));
  } finally {
    f.clean();
  }
});
test("source proof canonical hash and immutable snapshots survive caller mutation", async () => {
  const f = setup();
  try {
    const plan = f.plan();
    f.expectations.teamId = "MUTATED";
    const result = await api.executeBindingBuild(plan, f.compiler);
    assert.equal(result.state, "built");
    const d = api.describeBindingBuild(result.descriptor, f.clock);
    assert.equal(
      require("node:crypto")
        .createHash("sha256")
        .update(JSON.stringify(d.sourceProof))
        .digest("hex"),
      d.sourceProofSha256,
    );
    assert.equal(Reflect.set(d.sourceProof.compiler, "version", "different"), false);
    assert.throws(() => d.sourceProof.sourceRows.push({}));
    assert.equal(JSON.parse(fs.readFileSync(d.expectations.path)).teamId, "TEAM123");
    assert.equal(
      api.describeBindingBuild(result.descriptor, f.clock).sourceProofSha256,
      d.sourceProofSha256,
    );
  } finally {
    f.clean();
  }
});
test("cancel before execute admits no SDK build and no output", async () => {
  const f = setup();
  try {
    const plan = f.plan();
    f.cancel();
    const result = await api.executeBindingBuild(plan, f.compiler);
    assert.equal(result.state, "failed");
    assert.equal(f.builds(), 0);
    assert.equal(f.stops(), 0);
    assert.equal(result.receipt.cancelled, true);
    assert.equal(fs.existsSync(f.input.freshOutputRoot), false);
  } finally {
    f.clean();
  }
});
test("output parent swapped after plan refuses before any outside output acquisition", async () => {
  const f = setup();
  const parent = path.join(f.scratch, "parent"),
    held = path.join(f.scratch, "held"),
    outside = path.join(f.scratch, "outside");
  fs.mkdirSync(parent);
  fs.mkdirSync(outside);
  f.input.freshOutputRoot = path.join(parent, "binding");
  try {
    const plan = f.plan();
    assert(plan.admitted);
    fs.renameSync(parent, held);
    fs.symlinkSync(outside, parent);
    const result = await api.executeBindingBuild(plan, f.compiler);
    assert.equal(result.state, "failed");
    assert.deepEqual(fs.readdirSync(outside), []);
  } finally {
    f.clean();
  }
});
test("created output root swapped before second write cannot redirect the second output", async () => {
  let swap = () => {};
  const wrapped = {
    ...fs,
    closeSync(fd) {
      fs.closeSync(fd);
      swap();
    },
  };
  const selected = withFS(wrapped),
    f = setup(selected),
    outside = path.join(f.scratch, "outside"),
    held = path.join(f.scratch, "held");
  fs.mkdirSync(outside);
  try {
    const plan = f.plan();
    let swapped = false;
    swap = () => {
      if (!swapped && fs.existsSync(path.join(f.input.freshOutputRoot, "binding.mjs"))) {
        swapped = true;
        fs.renameSync(f.input.freshOutputRoot, held);
        fs.symlinkSync(outside, f.input.freshOutputRoot);
      }
    };
    const result = await selected.executeBindingBuild(plan, f.compiler);
    assert.equal(result.state, "failed");
    assert.deepEqual(fs.readdirSync(outside), []);
    assert.equal(fs.existsSync(path.join(held, "binding.mjs")), true);
  } finally {
    f.clean();
  }
});
test("clock expiry during final proof issuance cannot expose a built descriptor", async () => {
  const crypto = require("node:crypto");
  let expire = () => {};
  const wrapped = {
    ...crypto,
    createHash(...args) {
      const actual = crypto.createHash(...args),
        update = actual.update;
      actual.update = function (bytes, ...rest) {
        if (
          Buffer.isBuffer(bytes) &&
          bytes.includes(Buffer.from('"kind":"rea-binding-source-proof-v1"'))
        )
          expire();
        return update.call(this, bytes, ...rest);
      };
      return actual;
    },
  };
  const localModule = { exports: {} };
  const factory = vm.runInThisContext(
    "(function(require,module,exports,__filename,__dirname){\n" +
      fs.readFileSync(MODULE, "utf8") +
      "\n})",
    { filename: MODULE },
  );
  factory(
    (name) => (name === "node:crypto" ? wrapped : require(name)),
    localModule,
    localModule.exports,
    MODULE,
    __dirname,
  );
  const selected = localModule.exports,
    f = setup(selected);
  expire = () => f.setClock(91000);
  try {
    const result = await selected.executeBindingBuild(f.plan(), f.compiler);
    assert.equal(result.state, "failed");
    assert.equal(result.receipt.passed, false);
    assert.equal(f.stops(), 1);
  } finally {
    f.clean();
  }
});
