"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { EventEmitter } = require("node:events");
const { PassThrough, Writable } = require("node:stream");
const { createHash } = require("node:crypto");
const { runReaCandidateBuild } = require("./rea-candidate-build.cjs");
const { fixture: protocolFixture } = require("../rea-runtime/test-fixture.mjs");
const protocol = require("../rea-runtime/protocol.mjs");
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

function setup(t, change = () => {}) {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rea-candidate-")));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const repo = path.join(temp, "repo");
  const factory = path.join(temp, "factory");
  const output = path.join(temp, "candidate");
  fs.mkdirSync(path.join(repo, "packages/desktop"), { recursive: true });
  fs.mkdirSync(factory);
  for (const name of ["package.json", "packages/desktop/package.json"])
    fs.writeFileSync(path.join(repo, name), JSON.stringify({ version: "1.2.95" }));
  const events = [];
  let time = 1000;
  const input = new EventEmitter();
  Object.assign(input, {
    isTTY: true,
    readableEnded: false,
    destroyed: false,
    resume() {},
    pause() {},
  });
  let clock;
  let inspected;
  let bindingDescriptor;
  let stageDescriptor;
  let stageRoot;
  let app;
  const recipe = {
    outputRoot: output,
    factoryRoot: factory,
    hostCommit: "1".repeat(40),
    factoryCommit: "2".repeat(40),
    sourcePins: [{ path: path.join(repo, "package.json"), sha256: "a".repeat(64) }],
    signingLog: { path: "never-read", sha256: "a".repeat(64) },
    notaryProfile: "existing-profile",
    sources: {},
  };
  const proof = { manifestSha256: null, inventorySha256: null, signedRoles: { post: { app: {} } } };
  function write(file, body) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  }
  function sealFiles() {
    const manifest = protocolFixture().manifest;
    for (const row of manifest.inventory) {
      const body = Buffer.from(row.path);
      write(path.join(stageRoot, row.path), body);
      row.bytes = body.length;
      row.sha256 = sha(body);
    }
    for (const row of manifest.native)
      row.signedSha256 = manifest.inventory.find((item) => item.path === row.path).sha256;
    manifest.helper.relativePath =
      "Frameworks/open-Factory Helper.app/Contents/MacOS/open-Factory Helper";
    for (const row of [manifest.helper, manifest.framework]) {
      const body = Buffer.from(row.relativePath);
      write(path.join(app, "Contents", row.relativePath), body);
      row.sha256 = sha(body);
    }
    const main = Buffer.from("final-root-main");
    write(path.join(app, "Contents/MacOS/open-Factory"), main);
    proof.signedRoles.post.app.sha256 = sha(main);
    manifest.inventorySha256 = protocol.inventoryDigest(manifest.inventory);
    const bytes = Buffer.from(JSON.stringify(manifest));
    protocol.parseManifest(bytes); // Real owning protocol, no mirrored validator.
    write(path.join(stageRoot, "runtime-manifest.json"), bytes);
    proof.manifestSha256 = sha(bytes);
    proof.inventorySha256 = manifest.inventorySha256;
  }
  const modules = {
    config: { appId: "app.openfactory.desktop", mac: { notarize: true }, directories: {} },
    createAfterPackHandler({ stageRea }) {
      return (context) =>
        stageRea({ context, resourcesDir: path.join(context.app, "Contents/Resources") });
    },
    createAfterSignHandler() {
      return async () => {
        events.push("native-gate");
      };
    },
    resolveApp: (context) => context.app,
    stage: {
      inspectRuntimeSources(inputValue, currentClock) {
        events.push("inspect");
        assert.equal(inputValue.productName, "open-Factory");
        assert.equal(inputValue.teamId, "W9YFTLP24W");
        clock = currentClock;
        inspected = { admitted: true, buildExpectations: {} };
        return inspected;
      },
      createRuntimeStagePlan(value, currentClock) {
        assert.equal(value.sources, inspected);
        assert.equal(value.binding, bindingDescriptor);
        assert.equal(currentClock, clock);
        stageRoot = value.freshStageRoot;
        return { admitted: true };
      },
      stageRuntime() {
        stageDescriptor = Object.freeze({ marker: "private-stage" });
        return { state: "staged_unsealed", descriptor: stageDescriptor };
      },
    },
    binding: {
      createBindingBuildPlan(value, currentClock) {
        assert.equal(value.buildExpectations, inspected.buildExpectations);
        assert.equal(currentClock, clock);
        return Object.freeze({ marker: "plan" });
      },
      async executeBindingBuild(_plan, compiler) {
        try {
          await compiler.build({});
        } finally {
          await compiler.stop();
        }
        bindingDescriptor = Object.freeze({ marker: "private-binding" });
        return { state: "built", descriptor: bindingDescriptor };
      },
      describeBindingBuild(value, currentClock) {
        assert.equal(value, bindingDescriptor);
        assert.equal(currentClock, clock);
        return { originalEnd: clock.originalEnd };
      },
    },
    compiler: {
      async build() {
        events.push("compile");
      },
      async stop() {
        events.push("compiler-stop");
      },
    },
    seal(value, currentClock) {
      events.push("seal");
      assert.equal(value.stageDescriptor, stageDescriptor);
      assert.equal(currentClock, clock);
      assert.equal(value.privateIdentity, "A".repeat(40));
      sealFiles();
      return { completion: Promise.resolve({ state: "sealed", proof }) };
    },
    protocol,
    async build(config) {
      events.push("builder");
      assert.equal(config.directories.output, output);
      assert.equal(config.mac.notarize, true);
      app = path.join(output, "mac-arm64/Software Factory.app");
      fs.mkdirSync(path.join(app, "Contents/Resources"), { recursive: true });
      const context = { app, arch: 3, electronPlatformName: "darwin" };
      await config.afterPack(context);
      await config.mac.sign({
        app,
        platform: "darwin",
        type: "distribution",
        identityValidation: false,
        strictVerify: undefined,
        preAutoEntitlements: undefined,
        provisioningProfile: undefined,
      });
      events.push("notary");
      await config.afterSign(context);
      events.push("builder-complete");
      return [];
    },
  };
  const calls = [];
  const ports = {
    platform: "darwin",
    arch: "arm64",
    repoRoot: repo,
    env: {},
    input,
    now: () => time,
    loadModules: () => modules,
    verifySources: async () => {
      events.push("source-guard");
    },
    prepareStep: async (step) => {
      calls.push(step);
    },
    inspectArtifacts: async () => [],
    readIdentity: () => "A".repeat(40),
    spawnOriginal(command, args, options) {
      assert.equal(command, "/usr/bin/codesign");
      assert.equal(args.filter((value) => !value.startsWith("--")).length, 1);
      assert.equal(options.shell, false);
      events.push("verify");
      const child = new EventEmitter();
      child.stdin = new Writable({
        write(_data, _encoding, callback) {
          callback();
        },
      });
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      setImmediate(() => {
        child.stdout.end();
        child.stderr.end();
        setImmediate(() => {
          child.emit("exit", 0, null);
          child.emit("close", 0, null);
        });
      });
      return child;
    },
  };
  change({
    recipe,
    ports,
    modules,
    input,
    events,
    proof,
    setTime(value) {
      time = value;
    },
    getClock() {
      return clock;
    },
  });
  return { recipe, ports, modules, input, events, calls, output, getClock: () => clock };
}

test("candidate composes one private clock/brand, preserved notary/native order and real final artifact verification", async (t) => {
  const f = setup(t);
  const lease = runReaCandidateBuild(f.recipe, f.ports);
  assert(Object.isFrozen(lease));
  const row = await lease.completion;
  assert.equal(row.state, "candidate");
  assert(lease.current());
  assert.deepEqual(
    f.events.filter((value) => value !== "source-guard"),
    [
      "builder",
      "inspect",
      "compile",
      "compiler-stop",
      "seal",
      "notary",
      "native-gate",
      "verify",
      "builder-complete",
    ],
  );
  assert.equal(f.calls.length, 10);
  assert.equal(f.calls[1].environment.OPENKALS_WEB_PLATFORM, "electron");
  assert(f.calls[1].args.includes("--max-workers"));
  const receipt = JSON.parse(
    fs.readFileSync(path.join(f.output, ".rea-candidate-work/candidate-receipt.json")),
  );
  assert(receipt.candidate && receipt.requiresNormalOuterExit && receipt.finalVerdictPending);
  assert(!JSON.stringify(receipt).includes("A".repeat(40)));
  f.input.emit("end");
  assert(!lease.current());
});

test("builder work before afterPack is already bounded by the immutable build clock", async (t) => {
  const f = setup(t, ({ modules, setTime }) => {
    modules.build = async () => {
      setTime(1900000);
      return [];
    };
  });
  const row = await runReaCandidateBuild(f.recipe, f.ports).completion;
  assert.equal(row.state, "incomplete");
  assert(!f.events.includes("inspect"));
});

test("failed or quarantined sealer cannot proceed to notarization success", async (t) => {
  const f = setup(t, ({ modules }) => {
    modules.seal = () => ({
      completion: Promise.resolve({ state: "failed", cleanupIncomplete: true }),
    });
  });
  const row = await runReaCandidateBuild(f.recipe, f.ports).completion;
  assert.equal(row.state, "incomplete");
  assert(row.cleanupIncomplete);
  assert(!f.events.includes("notary"));
});

test("extra runtime data after notarization refuses before read-only verification", async (t) => {
  const f = setup(t, ({ modules }) => {
    modules.createAfterSignHandler = () => async (context) => {
      fs.writeFileSync(path.join(context.app, "Contents/Resources/rea/extra.js"), "drift");
    };
  });
  const row = await runReaCandidateBuild(f.recipe, f.ports).completion;
  assert.equal(row.state, "incomplete");
  assert(!f.events.includes("verify"));
});

test("missing profile route refuses before preparation and never requests new credentials", async (t) => {
  const f = setup(t, ({ recipe }) => {
    delete recipe.notaryProfile;
  });
  const row = await runReaCandidateBuild(f.recipe, f.ports).completion;
  assert.equal(row.state, "incomplete");
  assert.equal(f.calls.length, 0);
});

test("existing candidate is refused without overwrite or a second builder", async (t) => {
  const f = setup(t);
  const first = await runReaCandidateBuild(f.recipe, f.ports).completion;
  assert.equal(first.state, "candidate");
  const before = fs.readFileSync(path.join(f.output, ".rea-candidate-work/candidate-receipt.json"));
  const second = await runReaCandidateBuild(f.recipe, f.ports).completion;
  assert.equal(second.state, "incomplete");
  assert(
    before.equals(
      fs.readFileSync(path.join(f.output, ".rea-candidate-work/candidate-receipt.json")),
    ),
  );
  assert.equal(f.events.filter((value) => value === "builder").length, 1);
});

test("owner loss during normal terminal pause refuses a previously valid candidate", async (t) => {
  const f = setup(t, ({ input }) => {
    input.pause = () => input.emit("end");
  });
  const lease = runReaCandidateBuild(f.recipe, f.ports);
  const row = await lease.completion;
  assert.equal(row.state, "incomplete");
  assert(!lease.current());
  const receipt = JSON.parse(
    fs.readFileSync(path.join(f.output, ".rea-candidate-work/candidate-receipt.json")),
  );
  assert(receipt.finalVerdictPending); // Never authoritative before terminal/actual exit.
});

test("changed final root code after notarization refuses without a verification call", async (t) => {
  const f = setup(t, ({ modules }) => {
    modules.createAfterSignHandler = () => async (context) => {
      fs.writeFileSync(path.join(context.app, "Contents/MacOS/open-Factory"), "changed");
    };
  });
  const row = await runReaCandidateBuild(f.recipe, f.ports).completion;
  assert.equal(row.state, "incomplete");
  assert(!f.events.includes("verify"));
});

test("builder rejected after acquisition cannot pass with missing hooks", async (t) => {
  const f = setup(t, ({ modules }) => {
    modules.build = () => Promise.reject(Error("PRIVATE_PROVIDER_SENTINEL"));
  });
  const row = await runReaCandidateBuild(f.recipe, f.ports).completion;
  assert.equal(row.state, "incomplete");
  assert(!JSON.stringify(row).includes("PRIVATE_PROVIDER_SENTINEL"));
});

test("expired unresolved builder stays retained and cleanup-incomplete without retry", async (t) => {
  let release;
  const f = setup(t, ({ modules, setTime }) => {
    modules.build = () => {
      setTime(1900000);
      return new Promise((resolve) => {
        release = resolve;
      });
    };
  });
  const lease = runReaCandidateBuild(f.recipe, f.ports);
  const row = await lease.completion;
  assert.equal(row.state, "incomplete");
  assert(row.cleanupIncomplete);
  release([]);
  await Promise.resolve();
  assert(!lease.current()); // No late auto-clear or success after settlement.
});

test("replaced child directory identity refuses even when all file bytes match", async (t) => {
  const f = setup(t);
  const original = fs.readdirSync;
  let changed = false;
  fs.readdirSync = function observedRead(directory, ...args) {
    if (
      !changed &&
      directory ===
        path.join(f.output, "mac-arm64/Software Factory.app/Contents/Resources/rea/base")
    ) {
      changed = true;
      const saved = path.join(f.output, ".rea-candidate-work/saved-base");
      fs.renameSync(directory, saved);
      fs.cpSync(saved, directory, { recursive: true });
    }
    return Reflect.apply(original, fs, [directory, ...args]);
  };
  try {
    const row = await runReaCandidateBuild(f.recipe, f.ports).completion;
    assert(changed);
    assert.equal(row.state, "incomplete");
    assert(!f.events.includes("verify"));
  } finally {
    fs.readdirSync = original;
  }
});

test("extra empty runtime directory after notarization is refused", async (t) => {
  const f = setup(t, ({ modules }) => {
    modules.createAfterSignHandler = () => async (context) => {
      fs.mkdirSync(path.join(context.app, "Contents/Resources/rea/foreign-empty"));
    };
  });
  const row = await runReaCandidateBuild(f.recipe, f.ports).completion;
  assert.equal(row.state, "incomplete");
  assert(!f.events.includes("verify"));
});

for (const index of [0, 1])
  test(`log hash setup fault ${index + 1} has no unregistered descriptor or child`, async (t) => {
    const vm = require("node:vm");
    const f = setup(t);
    delete f.ports.prepareStep;
    let spawned = 0;
    f.ports.spawnOriginal = () => {
      spawned++;
      throw Error("must-not-spawn");
    };
    const originalOpen = fs.openSync;
    const originalClose = fs.closeSync;
    const opened = new Set();
    let openedCount = 0;
    let closedCount = 0;
    fs.openSync = function observedOpen(file, ...args) {
      const fd = Reflect.apply(originalOpen, fs, [file, ...args]);
      if (typeof file === "string" && /command-1-(?:stdout|stderr)\.log$/u.test(file)) {
        opened.add(fd);
        openedCount++;
      }
      return fd;
    };
    fs.closeSync = function observedClose(fd) {
      if (opened.delete(fd)) closedCount++;
      return Reflect.apply(originalClose, fs, [fd]);
    };
    let calls = 0;
    const loaded = { exports: {} };
    try {
      vm.runInNewContext(fs.readFileSync(path.join(__dirname, "rea-candidate-build.cjs"), "utf8"), {
        module: loaded,
        exports: loaded.exports,
        __dirname,
        __filename: path.join(__dirname, "rea-candidate-build.cjs"),
        process,
        Buffer,
        TextDecoder,
        setTimeout,
        clearTimeout,
        require(name) {
          if (name === "node:crypto")
            return {
              createHash(...args) {
                // Two bounded version-file hashes precede the first command setup.
                if (++calls === 3 + index) throw Error("hash-allocation-fault");
                return Reflect.apply(createHash, undefined, args);
              },
            };
          return require(name);
        },
      });
      const row = await loaded.exports.runReaCandidateBuild(f.recipe, f.ports).completion;
      assert.equal(row.state, "incomplete");
      assert.equal(row.cleanupIncomplete, false);
      assert.equal(spawned, 0);
      assert.equal(openedCount, index);
      assert.equal(closedCount, index);
      assert.equal(opened.size, 0);
    } finally {
      for (const fd of opened) originalClose(fd);
      fs.openSync = originalOpen;
      fs.closeSync = originalClose;
    }
  });

test("late preparation output is drained but never written after original end", async (t) => {
  const f = setup(t, ({ ports, setTime }) => {
    delete ports.prepareStep;
    ports.spawnOriginal = () => {
      const child = new EventEmitter();
      child.stdin = new Writable({
        write(_data, _encoding, callback) {
          callback();
        },
      });
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      function finishChild() {
        child.emit("exit", 0, null);
        child.emit("close", 0, null);
      }
      setImmediate(() => {
        setTime(1900000);
        child.stdout.end("late-output");
        child.stderr.end();
        setImmediate(finishChild);
      });
      return child;
    };
  });
  const row = await runReaCandidateBuild(f.recipe, f.ports).completion;
  assert.equal(row.state, "incomplete");
  assert.equal(
    fs.statSync(path.join(f.output, ".rea-candidate-work/command-1-stdout.log")).size,
    0,
  );
});

for (const route of ["environment", "config"])
  test(`certificate import ${route} route refuses before builder/signing`, async (t) => {
    const f = setup(t, ({ ports, modules }) => {
      if (route === "environment") ports.env.CSC_LINK = "PRIVATE_IMPORT_SENTINEL";
      else modules.config.mac.cscLink = "PRIVATE_IMPORT_SENTINEL";
    });
    const row = await runReaCandidateBuild(f.recipe, f.ports).completion;
    assert.equal(row.state, "incomplete");
    assert(!f.events.includes("builder"));
    assert(!f.events.includes("seal"));
    assert(!JSON.stringify(row).includes("PRIVATE_IMPORT_SENTINEL"));
  });

test("failed stage receipt is retained before refusal without raw fields or signer admission", async (t) => {
  const receipt = Object.freeze({
    schemaVersion: 1,
    phase: "verify",
    check: "tree",
    failure: "io",
    incomplete: false,
    passed: false,
    filesCopied: 14306,
    pendingFD: 0,
  });
  const f = setup(t, ({ modules }) => {
    modules.stage.stageRuntime = () => ({
      state: "failed",
      receipt: { ...receipt, error: "PRIVATE_STAGE_DRIVER_SENTINEL", path: "PRIVATE_PATH" },
    });
  });
  const row = await runReaCandidateBuild(f.recipe, f.ports).completion;
  assert.equal(row.state, "incomplete");
  const stored = JSON.parse(
    fs.readFileSync(path.join(f.output, ".rea-candidate-work/candidate-receipt.json"), "utf8"),
  );
  assert.deepEqual(stored.diagnostics.stage, receipt);
  assert(!f.events.includes("seal"));
  assert(!JSON.stringify(stored).includes("PRIVATE_STAGE_DRIVER_SENTINEL"));
  assert(!JSON.stringify(stored).includes("PRIVATE_PATH"));
});
