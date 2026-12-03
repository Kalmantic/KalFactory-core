"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { spawn } = require("node:child_process");
const { createRequire } = require("node:module");

const REPO = path.resolve(__dirname, "../../..");
const DESKTOP = path.join(REPO, "packages/desktop");
const DURATION = 1800000;
const RESERVE = 120000;
const HASH = /^[a-f0-9]{64}$/u;
const COMMIT = /^[a-f0-9]{40}$/u;
const CHECKLIST = "11 Oct Agent Squad release goal.md";
const CHECKLIST_SHA = "ec040f3070114b79cfe09d942e2efb95d9fed5048fe05ec2f83dc1d7858a34b9";
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const now = () => Number(process.hrtime.bigint() / 1000000n);
const active = new Set();
const CLOSE_UNKNOWN = Object.freeze({ code: "fd-close-unknown" });

function closeChecked(fd) {
  try {
    fs.closeSync(fd);
  } catch {
    throw CLOSE_UNKNOWN;
  }
}

function same(a, b) {
  return ["dev", "ino", "uid", "mode", "size", "mtimeMs", "ctimeMs", "nlink"].every(
    (key) => a[key] === b[key],
  );
}

function canonical(file) {
  assert(path.isAbsolute(file) && path.normalize(file) === file);
  assert(fs.realpathSync(file) === file);
  let current = file;
  while (true) {
    assert(!fs.lstatSync(current).isSymbolicLink());
    if (path.dirname(current) === current) break;
    current = path.dirname(current);
  }
}

// Stable streaming reads keep large frameworks/dist inventories out of memory.
function stable(file, cap, guard, capture = false) {
  guard();
  canonical(file);
  const before = fs.lstatSync(file);
  assert(before.isFile() && before.nlink === 1 && before.size <= cap);
  const hash = createHash("sha256");
  const chunks = [];
  let count = 0;
  const buffer = Buffer.alloc(Math.min(cap + 1, 65536));
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    assert(same(before, fs.fstatSync(fd)));
    while (true) {
      guard();
      const size = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (!size) break;
      count += size;
      assert(count <= cap);
      hash.update(buffer.subarray(0, size));
      if (capture) chunks.push(Buffer.from(buffer.subarray(0, size)));
    }
    assert(count === before.size && same(before, fs.fstatSync(fd)));
  } finally {
    closeChecked(fd); // Never retry an ambiguous close.
  }
  canonical(file);
  assert(same(before, fs.lstatSync(file)));
  guard();
  return { bytes: count, sha256: hash.digest("hex"), data: capture ? Buffer.concat(chunks) : null };
}

function directory(file) {
  canonical(file);
  const stat = fs.lstatSync(file);
  assert(stat.isDirectory() && stat.uid === process.getuid());
  return () => {
    canonical(file);
    const current = fs.lstatSync(file);
    assert(["dev", "ino", "uid", "mode"].every((key) => current[key] === stat[key]));
  };
}

function exclusive(file, bytes, guard) {
  guard();
  const fd = fs.openSync(
    file,
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW,
    0o600,
  );
  try {
    let count = 0;
    while (count < bytes.length) {
      guard();
      const size = fs.writeSync(fd, bytes, count, bytes.length - count);
      assert(size > 0);
      count += size;
    }
    const stat = fs.fstatSync(fd);
    assert(
      stat.isFile() && stat.uid === process.getuid() && stat.nlink === 1 && stat.size === count,
    );
  } finally {
    closeChecked(fd);
  }
  assert(stable(file, bytes.length, guard).sha256 === sha(bytes));
}

function inventory(root, guard, cap = 100000) {
  const rootGuard = directory(root);
  const rows = [];
  const directories = [];
  let bytes = 0;
  function walk(current, prefix, depth) {
    const targetGuard = directory(current);
    guard();
    rootGuard();
    targetGuard();
    assert(depth <= 32 && rows.length < cap);
    for (const name of fs.readdirSync(current).sort()) {
      assert(name !== "." && name !== ".." && !name.includes("\0"));
      const file = path.join(current, name);
      const relative = prefix + name;
      const stat = fs.lstatSync(file);
      if (stat.isDirectory()) {
        directories.push(relative);
        assert(directories.length <= 16384);
        walk(file, relative + "/", depth + 1);
      } else if (stat.isFile()) {
        const row = stable(file, 536870912, guard);
        bytes += row.bytes;
        assert(bytes <= 2147483648);
        rows.push({ path: relative, bytes: row.bytes, sha256: row.sha256 });
      } else {
        // Dependency preparation may retain in-tree links; never follow them.
        assert(stat.isSymbolicLink());
        const target = fs.readlinkSync(file);
        assert(!path.isAbsolute(target));
        const resolved = path.resolve(current, target);
        assert(resolved.startsWith(root + path.sep));
        rows.push({ path: relative, link: target });
      }
      assert(rows.length <= cap);
    }
    targetGuard();
    rootGuard();
    guard();
  }
  walk(root, "", 0);
  rows.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
  return {
    rows,
    directories: directories.sort(),
    files: rows.length,
    bytes,
    sha256: sha(Buffer.from(JSON.stringify(rows))),
  };
}

function defaultModules(environment) {
  const requireHere = createRequire(__filename);
  const builder = requireHere("electron-builder");
  const compilerPath = requireHere.resolve(path.join(REPO, "node_modules/esbuild"));
  const compiler = requireHere(compilerPath);
  return {
    config: require("./resolve-electron-builder-config.cjs").resolveElectronBuilderConfig(
      environment,
    ),
    createAfterPackHandler: require("./after-pack.js").createAfterPackHandler,
    createAfterSignHandler: require("./after-sign.js").createAfterSignHandler,
    resolveApp: require("./packaged-app-path.cjs").resolvePackagedMacAppPath,
    stage: require("./rea-runtime-stage.cjs"),
    binding: require("./rea-runtime-binding.cjs"),
    seal: require("./rea-runtime-seal.cjs").startRuntimeSeal,
    protocol: require("../rea-runtime/protocol.mjs"),
    compiler,
    compilerPath,
    build: (config) =>
      builder.build({
        projectDir: DESKTOP,
        publish: "never",
        targets: builder.Platform.MAC.createTarget(["dir"], builder.Arch.arm64),
        config,
      }),
  };
}

/** Build-only private recipe/ports, never a public RPC. Completion is immediately
 * handled, including refusal before IO. A caller must retain actual outer exit.
 * No build, signer, compiler or credential operation occurs on module import.
 */
function runReaCandidateBuild(recipe, construction = {}) {
  const ports = {
    now,
    input: process.stdin,
    env: process.env,
    repoRoot: REPO,
    platform: process.platform,
    arch: process.arch,
    spawnOriginal: spawn,
    loadModules: defaultModules,
    ...construction,
  };
  const input = ports.input;
  const promises = [];
  const children = [];
  const diagnostics = {
    stage: null,
    seal: null,
    sourceProofSha256: null,
    compilerProofSha256: null,
  };
  let cancelled = false;
  let phase = "admission";
  let firstFailure = null;
  let uncertain = false;
  let prepClock;
  let buildClock;
  let outputGuard;
  let workGuard;
  let output;
  let work;
  let totalLogBytes = 0;
  let ownerInstalled = false;
  let result;
  let finalCandidate = false;
  let paused = false;
  const cancel = () => {
    cancelled = true;
  };
  const fail = (code) => {
    firstFailure ??= code;
  };
  function gate(clock, cleanup = false) {
    assert(clock && ports.now() < clock.originalEnd - (cleanup ? 0 : RESERVE));
    assert(!cancelled && input.isTTY && !input.readableEnded && !input.destroyed);
    outputGuard?.();
    workGuard?.();
  }
  // Retain original/handlers BEFORE racing any timer, including already expired
  // originals. No resolved promise may win an expired admission race.
  function bounded(original, end, cleanup = false) {
    const admitted = ports.now() < end && (cleanup || !cancelled);
    return new Promise((resolve, reject) => {
      let timer;
      const finish = (ok, value) => {
        clearTimeout(timer);
        if (!admitted || ports.now() >= end || (!cleanup && cancelled))
          reject(Error("deadline-or-owner"));
        else if (ok) resolve(value);
        else reject(Error("operation-failed"));
      };
      void Promise.resolve(original).then(
        (value) => finish(true, value),
        () => finish(false),
      );
      timer = setTimeout(() => reject(Error("deadline")), Math.max(1, end - ports.now()));
    });
  }
  function createClock() {
    return Object.freeze({
      originalEnd: ports.now() + DURATION,
      now: ports.now,
      aborted: () => cancelled,
      wait: (original, end) => bounded(original, end),
    });
  }
  function retain(label, acquire) {
    const row = { label, returned: false, settled: false, rejected: false, original: null };
    promises.push(row);
    try {
      row.original = acquire();
      assert(row.original && typeof row.original.then === "function");
      row.returned = true;
      void row.original.then(
        () => {
          row.settled = true;
          return undefined;
        },
        () => {
          row.settled = true;
          row.rejected = true;
        },
      );
      return row.original;
    } catch {
      uncertain = true;
      throw Error("acquisition-unknown");
    }
  }
  function mkdir(file) {
    outputGuard();
    fs.mkdirSync(file, { mode: 0o700 });
    return directory(file);
  }
  async function command(label, executable, args, cwd, environment, currentClock, capture = false) {
    gate(currentClock);
    assert(children.length < 128);
    const row = {
      label,
      returned: false,
      spawnAttempted: false,
      logFdsKnownClosed: false,
      exited: false,
      closed: false,
      code: null,
      signal: null,
      error: false,
      inputEnded: false,
      stdoutEnded: false,
      stderrEnded: false,
      stdoutBytes: 0,
      stderrBytes: 0,
    };
    children.push(row);
    const logs = [];
    let child;
    let logCloseUnknown = false;
    function closeLogs() {
      for (const log of logs) {
        if (log.fd === null) continue;
        const fd = log.fd;
        log.fd = null; // Ambiguous close must never be retried.
        try {
          fs.closeSync(fd);
          row[log.name + "Sha256"] = log.hash.digest("hex");
        } catch {
          uncertain = true;
          logCloseUnknown = true;
        }
      }
      row.logFdsKnownClosed = !logCloseUnknown && logs.every((log) => log.fd === null);
    }
    try {
      for (const name of ["stdout", "stderr"]) {
        workGuard();
        const file = path.join(work, `command-${children.length}-${name}.log`);
        const log = { name, fd: null, hash: createHash("sha256"), bytes: 0, chunks: [] };
        logs.push(log); // Hash/storage and the owning record exist BEFORE open.
        log.fd = fs.openSync(
          file,
          fs.constants.O_WRONLY |
            fs.constants.O_CREAT |
            fs.constants.O_EXCL |
            fs.constants.O_NOFOLLOW,
          0o600,
        );
      }
      gate(currentClock);
      row.spawnAttempted = true;
      child = ports.spawnOriginal(executable, args, {
        cwd,
        env: environment,
        shell: false,
        detached: false,
        stdio: ["pipe", "pipe", "pipe"],
      });
      row.returned = true; // Register original before stream assertions or binding.
      row.original = child;
      let resolveClose;
      const closed = new Promise((resolve) => {
        resolveClose = resolve;
      });
      row.closedOriginal = closed;
      child.once("error", () => {
        row.error = true;
      });
      child.once("exit", (code, signal) => {
        row.exited = true;
        row.code = code;
        row.signal = signal === null ? null : "other";
      });
      child.once("close", () => {
        row.closed = true;
        closeLogs();
        resolveClose();
      });
      assert(child.stdin && child.stdout && child.stderr);
      for (const log of logs) {
        const stream = child[log.name];
        stream.on("error", () => {
          row.error = true;
        });
        stream.on("end", () => {
          row[log.name + "Ended"] = true;
        });
        stream.on("data", (chunk) => {
          row[log.name + "Bytes"] += chunk.length;
          totalLogBytes += chunk.length;
          if (
            row[log.name + "Bytes"] > (label === "post-notary-verify" ? 65536 : 16777216) ||
            totalLogBytes > 268435456
          ) {
            row.error = true;
            fail("log_limit");
            return; // Continue draining without retaining late/overflow data.
          }
          try {
            gate(currentClock, true);
            let count = 0;
            while (count < chunk.length) {
              const size = fs.writeSync(log.fd, chunk, count, chunk.length - count);
              assert(size > 0);
              count += size;
            }
            gate(currentClock, true);
            log.bytes += count;
            log.hash.update(chunk);
            if (capture && log.name === "stdout") log.chunks.push(Buffer.from(chunk));
          } catch {
            row.error = true;
            fail("log_io");
          }
        });
      }
      child.stdin.on("error", () => {
        row.error = true;
      });
      const ended = retain(
        label + "-input",
        () =>
          new Promise((resolve, reject) => {
            child.stdin.once("error", reject);
            child.stdin.end(() => {
              row.inputEnded = true;
              resolve();
            });
          }),
      );
      row.closedOriginal = closed;
      await bounded(closed, currentClock.originalEnd);
      await bounded(ended, currentClock.originalEnd);
      assert(
        row.exited &&
          row.closed &&
          row.code === 0 &&
          row.signal === null &&
          !row.error &&
          row.inputEnded &&
          row.stdoutEnded &&
          row.stderrEnded,
      );
      gate(currentClock);
      return Buffer.concat(logs[0].chunks);
    } catch {
      if (row.spawnAttempted && !row.returned) uncertain = true;
      throw Error("command-failed");
    } finally {
      // A live child must retain its log FDs: data listeners may still use them.
      if (!child || row.closed) {
        closeLogs();
      } else {
        uncertain = true;
        row.logs = logs;
      }
    }
  }
  function admitOutput() {
    assert(ports.platform === "darwin" && ports.arch === "arm64");
    assert(!firstFailure);
    gate(prepClock);
    assert(recipe && HASH.test(recipe.signingLog?.sha256));
    assert(COMMIT.test(recipe.hostCommit) && COMMIT.test(recipe.factoryCommit));
    assert(Array.isArray(recipe.sourcePins) && recipe.sourcePins.length > 0);
    canonical(ports.repoRoot);
    canonical(recipe.factoryRoot);
    assert(
      path.isAbsolute(recipe.outputRoot) && path.normalize(recipe.outputRoot) === recipe.outputRoot,
    );
    output = recipe.outputRoot;
    assert(!active.has(output));
    active.add(output); // A partial candidate is never retried in this process.
    const parentGuard = directory(path.dirname(output));
    parentGuard();
    fs.mkdirSync(output, { mode: 0o700 });
    outputGuard = directory(output);
    work = path.join(output, ".rea-candidate-work");
    workGuard = mkdir(work);
    gate(prepClock);
    for (const relative of ["package.json", "packages/desktop/package.json"]) {
      const data = stable(
        path.join(ports.repoRoot, relative),
        1048576,
        () => gate(prepClock),
        true,
      ).data;
      assert(JSON.parse(data).version === "1.2.95");
    }
  }
  function restoreEnvironment(originalEnv) {
    // Do not change a delegated still-running builder's environment.
    if (promises.every((row) => row.settled))
      for (const [key, value] of Object.entries(originalEnv)) {
        if (value === undefined) delete ports.env[key];
        else ports.env[key] = value;
      }
  }
  function refuseImportEnvironment(environment) {
    for (const key of [
      "CSC_LINK",
      "CSC_KEY_PASSWORD",
      "CSC_INSTALLER_LINK",
      "CSC_INSTALLER_KEY_PASSWORD",
    ])
      assert(!Object.hasOwn(environment, key));
  }
  async function perform() {
    try {
      prepClock = createClock();
      admitOutput();
      phase = "notary_configuration";
      const environment = {
        ...ports.env,
        OPENKALS_DISTRIBUTION: "official",
        OPENKALS_DESKTOP_SMOKE: "0",
        OPENKALS_FACTORY_PLUGIN_SOURCE: recipe.factoryRoot,
      };
      refuseImportEnvironment(environment);
      const profile = environment.APPLE_KEYCHAIN_PROFILE || recipe.notaryProfile;
      assert(
        typeof profile === "string" &&
          /^[\x20-\x7e]{1,128}$/u.test(profile) &&
          profile === profile.trim(),
      );
      assert(!recipe.notaryProfile || recipe.notaryProfile === profile);
      for (const key of [
        "APPLE_ID",
        "APPLE_APP_SPECIFIC_PASSWORD",
        "APPLE_API_KEY",
        "APPLE_API_KEY_ID",
        "APPLE_API_ISSUER",
      ])
        assert(!environment[key]);
      environment.APPLE_KEYCHAIN_PROFILE = profile;
      const repo = ports.repoRoot;
      const desktop = path.join(repo, "packages/desktop");
      const sourceGuard = async (currentClock) => {
        gate(currentClock);
        if (ports.verifySources)
          await bounded(
            retain("source-guard", () => ports.verifySources(recipe)),
            currentClock.originalEnd - RESERVE,
          );
        else {
          for (const [root, commit, host] of [
            [repo, recipe.hostCommit, true],
            [recipe.factoryRoot, recipe.factoryCommit, false],
          ]) {
            const options = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-C", root];
            const head = await command(
              "source-head",
              "/usr/bin/git",
              [...options, "rev-parse", "HEAD"],
              repo,
              environment,
              currentClock,
              true,
            );
            assert(head.toString("ascii") === commit + "\n");
            const branch = await command(
              "source-branch",
              "/usr/bin/git",
              [...options, "symbolic-ref", "--short", "HEAD"],
              repo,
              environment,
              currentClock,
              true,
            );
            assert(branch.toString("ascii") === "main\n");
            const status = await command(
              "source-status",
              "/usr/bin/git",
              [...options, "status", "--porcelain=v1", "-z", "--untracked-files=no"],
              repo,
              environment,
              currentClock,
              true,
            );
            const entries = status.toString("utf8").split("\0").filter(Boolean);
            assert(entries.every((entry) => host && entry === " M " + CHECKLIST));
            if (entries.length)
              assert(
                stable(path.join(repo, CHECKLIST), 1048576, () => gate(currentClock)).sha256 ===
                  CHECKLIST_SHA,
              );
          }
          for (const pin of recipe.sourcePins) {
            assert(HASH.test(pin.sha256));
            assert(stable(pin.path, 536870912, () => gate(currentClock)).sha256 === pin.sha256);
          }
        }
        gate(currentClock);
      };
      phase = "preparation";
      const steps = [
        ["app-deps", "npm", ["run", "build:app-deps:clean"], repo],
        [
          "web",
          process.execPath,
          [
            path.join(repo, "node_modules/expo/bin/cli"),
            "export",
            "--platform",
            "web",
            "--max-workers",
            "1",
            "--clear",
          ],
          path.join(repo, "packages/app"),
        ],
        ["web-stamp", "npm", ["run", "stamp:web", "--workspace=@openkals/app"], repo],
        ["server", "npm", ["run", "build:server:clean"], repo],
        ["desktop", "npm", ["run", "build:main", "--workspace=@openkals/desktop"], repo],
        ...["factory-plugin", "profiler-plugin", "linear-plugin", "openwiki", "rea"].map((name) => [
          "stage-" + name,
          process.execPath,
          [path.join(desktop, `scripts/stage-bundled-${name}.mjs`)],
          desktop,
        ]),
      ];
      for (const [label, executable, args, cwd] of steps) {
        await sourceGuard(prepClock);
        if (ports.prepareStep)
          await bounded(
            retain(label, () =>
              ports.prepareStep({
                label,
                executable,
                args,
                cwd,
                environment: { ...environment, OPENKALS_WEB_PLATFORM: "electron" },
              }),
            ),
            prepClock.originalEnd - RESERVE,
          );
        else
          await command(
            label,
            executable,
            args,
            cwd,
            { ...environment, OPENKALS_WEB_PLATFORM: "electron" },
            prepClock,
          );
        gate(prepClock);
        assert(!firstFailure);
      }
      await sourceGuard(prepClock);
      const artifactRoots = [
        "packages/app/dist",
        "packages/server/dist",
        "packages/desktop/dist",
        ...["software-factory", "profiler", "linear"].map(
          (name) => "packages/desktop/resources/bundled-plugins/" + name,
        ),
        "packages/desktop/resources/bundled-openwiki",
        "packages/desktop/resources/bundled-rea",
      ];
      const artifacts = ports.inspectArtifacts
        ? await bounded(
            retain("artifact-inspection", () => ports.inspectArtifacts()),
            prepClock.originalEnd - RESERVE,
          )
        : artifactRoots.map((relative) => {
            const row = inventory(path.join(repo, relative), () => gate(prepClock));
            return { path: relative, files: row.files, bytes: row.bytes, sha256: row.sha256 };
          });
      gate(prepClock);
      phase = "identity";
      const privateIdentity = ports.readIdentity
        ? ports.readIdentity()
        : (() => {
            const bytes = stable(recipe.signingLog.path, 67108864, () => gate(prepClock), true);
            assert(bytes.sha256 === recipe.signingLog.sha256);
            const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
              bytes.data,
            );
            assert([...text.matchAll(/identityHash/gu)].length === 1);
            const found =
              /(?:^|\n)[^\n]*\bidentityHash=([0-9A-Fa-f]{40}) provisioningProfile=none(?:\n|$)/u.exec(
                text,
              );
            assert(found);
            return found[1].toUpperCase();
          })();
      assert(/^[A-F0-9]{40}$/u.test(privateIdentity));
      gate(prepClock);
      const originalEnv = {};
      for (const key of [
        "OPENKALS_DISTRIBUTION",
        "OPENKALS_DESKTOP_SMOKE",
        "OPENKALS_FACTORY_PLUGIN_SOURCE",
        "APPLE_KEYCHAIN_PROFILE",
      ]) {
        originalEnv[key] = ports.env[key];
      }
      const modules = ports.loadModules(environment);
      for (const config of [modules.config, modules.config.mac]) {
        for (const key of [
          "cscLink",
          "cscKeyPassword",
          "cscInstallerLink",
          "cscInstallerKeyPassword",
        ])
          assert(!Object.hasOwn(config, key));
      }
      const records = new Map();
      let signed = false;
      let afterSigned = false;
      const recordFor = (app) => {
        gate(buildClock);
        const record = records.get(app);
        assert(record && records.size === 1);
        return record;
      };
      const afterPack = modules.createAfterPackHandler({
        async stageRea({ context, resourcesDir }) {
          gate(buildClock);
          assert(context.electronPlatformName === "darwin" && context.arch === 3);
          const app = modules.resolveApp(context);
          assert(app === path.join(output, "mac-arm64/Software Factory.app"));
          canonical(app);
          assert(resourcesDir === path.join(app, "Contents/Resources") && !records.has(app));
          const record = { state: "staging", descriptor: null, seal: null };
          records.set(app, record);
          try {
            phase = "c1_inspect";
            const inspected = modules.stage.inspectRuntimeSources(
              {
                ...recipe.sources,
                productName: "open-Factory",
                teamId: "W9YFTLP24W",
                runnerRoot: path.join(desktop, "rea-runtime"),
              },
              buildClock,
            );
            gate(buildClock);
            if (!inspected.admitted) {
              uncertain = true;
              throw Error("source-refused");
            }
            diagnostics.sourceProofSha256 = inspected.sourceProofSha256 || null;
            phase = "binding_compile";
            const plan = modules.binding.createBindingBuildPlan(
              {
                freshOutputRoot: path.join(work, "binding"),
                buildExpectations: inspected.buildExpectations,
              },
              buildClock,
            );
            const compilerPort = {
              build: (options) => retain("compiler-build", () => modules.compiler.build(options)),
              stop: () => retain("compiler-stop", () => modules.compiler.stop()),
            };
            const built = await bounded(
              retain("binding-execution", () =>
                modules.binding.executeBindingBuild(plan, compilerPort),
              ),
              buildClock.originalEnd - RESERVE,
            );
            gate(buildClock);
            if (built.state !== "built") {
              uncertain = true;
              throw Error("binding-refused");
            }
            const description = modules.binding.describeBindingBuild(built.descriptor, buildClock);
            assert(description.originalEnd === buildClock.originalEnd);
            diagnostics.compilerProofSha256 = description.sourceProofSha256 || null;
            phase = "c1_stage";
            const stagePlan = modules.stage.createRuntimeStagePlan(
              {
                sources: inspected,
                binding: built.descriptor,
                freshStageRoot: path.join(resourcesDir, "rea"),
              },
              buildClock,
            );
            if (!stagePlan.admitted) {
              uncertain = true;
              throw Error("stage-refused");
            }
            const staged = modules.stage.stageRuntime(stagePlan);
            if (staged.state === "failed") {
              const receipt = staged.receipt;
              assert(receipt.schemaVersion === 1);
              assert(["plan", "copy", "verify", "complete"].includes(receipt.phase));
              assert(
                [
                  null,
                  "directories",
                  "tree",
                  "content",
                  "source",
                  "binding",
                  "final-fence",
                ].includes(receipt.check),
              );
              assert(
                ["deadline", "cancelled", "destination", "io", "binding_mismatch"].includes(
                  receipt.failure,
                ),
              );
              assert(typeof receipt.incomplete === "boolean" && receipt.passed === false);
              assert(
                Number.isSafeInteger(receipt.filesCopied) &&
                  receipt.filesCopied >= 0 &&
                  receipt.filesCopied <= 20000,
              );
              assert(
                Number.isSafeInteger(receipt.pendingFD) &&
                  receipt.pendingFD >= 0 &&
                  receipt.pendingFD <= 20000,
              );
              diagnostics.stage = Object.freeze({
                schemaVersion: receipt.schemaVersion,
                phase: receipt.phase,
                check: receipt.check,
                failure: receipt.failure,
                incomplete: receipt.incomplete,
                passed: receipt.passed,
                filesCopied: receipt.filesCopied,
                pendingFD: receipt.pendingFD,
              });
            }
            gate(buildClock);
            if (staged.state !== "staged_unsealed") {
              uncertain = true;
              throw Error("stage-refused");
            }
            record.descriptor = staged.descriptor;
            record.state = "staged";
          } catch {
            // The producer owns private IO state; a thrown acquisition cannot
            // be reconstructed by this caller as a clean no-acquisition result.
            uncertain = true;
            throw Error("stage-acquisition-refused");
          }
        },
      });
      const existingAfterSign = modules.createAfterSignHandler({ env: environment });
      const config = {
        ...modules.config,
        directories: { ...modules.config.directories, output },
        afterPack,
        mac: {
          ...modules.config.mac,
          notarize: true,
          async sign(options) {
            const record = recordFor(options.app);
            assert(record.state === "staged" && !signed);
            signed = true;
            record.state = "signing";
            phase = "seal";
            const sealResult = await bounded(
              retain("seal", () => {
                record.seal = modules.seal(
                  {
                    stageDescriptor: record.descriptor,
                    appRoot: options.app,
                    builderSignOptions: options,
                    privateIdentity,
                  },
                  buildClock,
                );
                return record.seal.completion;
              }),
              buildClock.originalEnd - RESERVE,
            );
            diagnostics.seal = sealResult;
            gate(buildClock);
            if (sealResult.state !== "sealed") {
              if (sealResult.cleanupIncomplete || sealResult.quarantined) uncertain = true;
              throw Error("seal-refused");
            }
            record.proof = sealResult.proof;
            record.state = "sealed";
          },
        },
        async afterSign(context) {
          const app = modules.resolveApp(context);
          const record = recordFor(app);
          assert(record.state === "sealed" && !afterSigned);
          afterSigned = true;
          phase = "after_sign_native";
          await bounded(
            retain("after-sign-native", () => existingAfterSign(context)),
            buildClock.originalEnd - RESERVE,
          );
          gate(buildClock);
          phase = "post_notary";
          if (ports.verifyAfterNotary)
            await bounded(
              retain("post-notary", () => ports.verifyAfterNotary({ app, proof: record.proof })),
              buildClock.originalEnd - RESERVE,
            );
          else {
            const guard = () => gate(buildClock);
            const root = path.join(app, "Contents/Resources/rea");
            const manifestBytes = stable(
              path.join(root, "runtime-manifest.json"),
              8388608,
              guard,
              true,
            );
            assert(manifestBytes.sha256 === record.proof.manifestSha256);
            const manifest = modules.protocol.parseManifest(manifestBytes.data);
            assert(
              modules.protocol.inventoryDigest(manifest.inventory) === record.proof.inventorySha256,
            );
            const actualTree = inventory(root, guard, 20001);
            const actual = actualTree.rows.filter((row) => row.path !== "runtime-manifest.json");
            const expectedDirectories = new Set();
            for (const item of manifest.inventory) {
              let parent = path.posix.dirname(item.path);
              while (parent !== ".") {
                expectedDirectories.add(parent);
                parent = path.posix.dirname(parent);
              }
            }
            assert.deepEqual(actualTree.directories, [...expectedDirectories].sort());
            assert(modules.protocol.inventoryDigest(actual) === record.proof.inventorySha256);
            const targets = [
              [
                path.join(app, "Contents/MacOS/open-Factory"),
                record.proof.signedRoles.post.app.sha256,
              ],
              [path.join(app, "Contents", manifest.helper.relativePath), manifest.helper.sha256],
              [
                path.join(app, "Contents", manifest.framework.relativePath),
                manifest.framework.sha256,
              ],
            ];
            for (const [file, expected] of targets)
              assert(stable(file, 536870912, guard).sha256 === expected);
            await command(
              "post-notary-verify",
              "/usr/bin/codesign",
              [
                "--verify",
                "--deep",
                "--strict",
                "--all-architectures",
                '--test-requirement==anchor apple generic and certificate leaf[subject.OU] = "W9YFTLP24W"',
                app,
              ],
              work,
              environment,
              buildClock,
            );
          }
          gate(buildClock);
          record.state = "verified";
        },
      };
      gate(prepClock);
      buildClock = createClock(); // BEFORE builder acquisition, including pre-afterPack work.
      phase = "builder";
      try {
        for (const key of Object.keys(originalEnv)) ports.env[key] = environment[key];
        gate(buildClock);
        const original = retain("builder", () => modules.build(config));
        await bounded(original, buildClock.originalEnd - RESERVE);
        gate(buildClock);
        assert(
          signed &&
            afterSigned &&
            records.size === 1 &&
            [...records.values()][0].state === "verified",
        );
        phase = "source_final";
        await sourceGuard(buildClock);
        phase = "builder_complete";
        result = {
          state: "candidate",
          version: "1.2.95",
          hostCommit: recipe.hostCommit,
          factoryCommit: recipe.factoryCommit,
          artifacts,
          sealProof: [...records.values()][0].proof,
          notaryProfileRouteSelected: true,
          afterSignNativeFulfilled: true,
          published: false,
        };
      } finally {
        restoreEnvironment(originalEnv);
      }
    } catch (error) {
      if (error === CLOSE_UNKNOWN) uncertain = true;
      fail(cancelled ? "owner" : phase + "_refused");
    }
  }
  async function joinOriginals(currentClock) {
    if (currentClock) {
      for (const row of promises)
        if (row.returned && !row.settled) {
          try {
            await bounded(row.original, currentClock.originalEnd, true);
          } catch {
            uncertain = true;
          }
        }
      for (const row of children)
        if (row.returned && !row.closed && row.closedOriginal) {
          try {
            await bounded(row.closedOriginal, currentClock.originalEnd, true);
          } catch {
            uncertain = true;
          }
        }
    }
  }
  async function completeCandidate() {
    const currentClock = buildClock || prepClock;
    await joinOriginals(currentClock);
    const joined = () =>
      !uncertain &&
      promises.every((row) => row.returned && row.settled) &&
      children.every((row) =>
        !row.spawnAttempted
          ? row.logFdsKnownClosed
          : row.returned &&
            row.logFdsKnownClosed &&
            row.exited &&
            row.closed &&
            row.stdoutEnded &&
            row.stderrEnded,
      );
    let candidate =
      !!result &&
      !firstFailure &&
      joined() &&
      children.every((row) => !row.error && row.code === 0 && row.signal === null);
    const publicRow = {
      schemaVersion: 1,
      candidate,
      finalVerdictPending: true,
      phase,
      failure: firstFailure,
      cleanupIncomplete: !joined(),
      ownerCancelled: cancelled,
      sdkChildrenDelegated: true,
      allOriginalSignerChildrenProved: false,
      allOriginalCompilerChildrenProved: false,
      synchronousIOHardPreemptionGuaranteed: false,
      promises: promises.map(({ label, returned, settled, rejected }) => ({
        label,
        returned,
        settled,
        rejected,
      })),
      children: children.map(
        ({ original: _original, closedOriginal: _closed, logs: _logs, ...row }) => row,
      ),
      result: candidate ? result : null,
      diagnostics,
      requiresNormalOuterExit: true,
    };
    try {
      gate(currentClock, true);
      exclusive(
        path.join(work, "candidate-receipt.json"),
        Buffer.from(JSON.stringify(publicRow) + "\n"),
        () => gate(currentClock, true),
      );
      gate(currentClock, true);
      exclusive(
        path.join(work, "terminal-summary.json"),
        Buffer.from(
          JSON.stringify({
            schemaVersion: 1,
            candidate,
            finalVerdictPending: true,
            requiresNormalOuterExit: true,
          }) + "\n",
        ),
        () => gate(currentClock, true),
      );
      gate(currentClock, true);
      input.pause();
      paused = true;
      gate(currentClock, true);
      candidate = candidate && joined();
    } catch (error) {
      if (error === CLOSE_UNKNOWN) uncertain = true;
      fail("terminal_refused");
      candidate = false;
    }
    if (ownerInstalled && !paused) {
      try {
        input.pause();
      } catch {
        candidate = false;
      }
    }
    finalCandidate = candidate;
    return Object.freeze({
      state: candidate ? "candidate" : "incomplete",
      candidate,
      failure: firstFailure,
      cleanupIncomplete: !joined(),
      requiresNormalOuterExit: true,
    });
  }
  // Observe the actual owner synchronously, before the first async yield or IO.
  try {
    assert(input?.isTTY && !input.readableEnded && !input.destroyed);
    for (const event of ["end", "error", "close"]) input.on(event, cancel);
    ownerInstalled = true;
    input.resume();
  } catch {
    fail("owner_admission");
  }
  const completion = Promise.resolve().then(perform).then(completeCandidate);
  void completion.catch(() => undefined);
  return Object.freeze({
    completion,
    // The fixed outer launcher must recheck after its own final write/pause and
    // combine with actual exit0. A completed promise alone is only a candidate.
    current: () =>
      finalCandidate &&
      !cancelled &&
      !input.readableEnded &&
      !input.destroyed &&
      ports.now() < (buildClock || prepClock).originalEnd,
  });
}

module.exports = { runReaCandidateBuild };
