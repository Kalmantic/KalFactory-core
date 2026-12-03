import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import { createBindingSession } from "./binding-core.mjs";
import { createSignatureAttestor } from "./signatures.mjs";
import { canonicalEntitlements } from "./entitlements.mjs";
import { encodeExpectations } from "./expectations.mjs";
import { fixture } from "../rea-runtime/test-fixture.mjs";
import { parseManifest } from "../rea-runtime/protocol.mjs";
/** @typedef {import('./binding-core.mjs').ConstructionPorts} Ports */
/** @typedef {import('./binding-core.mjs').Dependencies} Dependencies */
/** @typedef {import('../rea-runtime/runtime-binding.mjs').RuntimeAdmission} Admission */
/** @param {Uint8Array} bytes */ const sha = (bytes) =>
  createHash("sha256").update(bytes).digest("hex");
function setup() {
  let clock = 1000,
    cancelled = false;
  const data = fixture(),
    emptyEntitlements = canonicalEntitlements("").sha256;
  const paths = [
    "dist/application/javascript/JavaScriptApplicationService.js",
    "dist/application/javascript/JavaScriptArtifactReconstruction.js",
    "dist/artifacts/javascript/JavaScriptSourceAnalysis.js",
    "dist/javascript/analysis/JavaScriptAnalysisWorker.js",
  ];
  data.manifest.patches.forEach((p, i) => {
    p.path = "node_modules/rea-agents/" + paths[i];
  });
  for (const row of data.manifest.native) row.entitlementsSha256 = emptyEntitlements;
  data.manifest.helper.entitlementsSha256 = emptyEntitlements;
  const manifest = parseManifest(JSON.stringify(data.manifest)),
    digest = sha(Buffer.from(JSON.stringify(manifest)));
  const build = {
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
  const bytes = encodeExpectations(build),
    root = "/owned/App.app",
    resources = root + "/Contents/Resources",
    helper = root + "/Contents/Frameworks/App Helper.app/Contents/MacOS/App Helper";
  /** @type {Admission} */ const admission = {
    schemaVersion: 1,
    jobRoot: "/jobs/one",
    descriptorSha256: "a".repeat(64),
    jobId: "job",
    nonce: "nonce",
    owner: { installId: "install", hostId: "host", workspaceId: "workspace" },
    resourceDigest: digest,
    originalEnd: 91000,
    workEnd: 81000,
    uid: 501,
    resourcesPath: resources,
    nodeExecPath: helper,
    platform: "darwin",
    arch: "arm64",
  };
  /** @type {import('./signatures.mjs').SpawnSpec[]} */ const calls = [];
  /** @type {Promise<unknown>[]} */ const tracked = [];
  /** @type {string[]} */ const canonical = [];
  /** @type {Ports} */ const ports = {
    now: () => clock,
    wait: async (p, end) => {
      assert(clock < end);
      return await p;
    },
    cancelled: () => cancelled,
    track: (p) => {
      tracked.push(p);
      return p;
    },
    readStable: async (file, cap) => {
      assert.equal(file, resources + "/rea/runtime-binding-v1/build-expectations.json");
      assert.equal(cap, 65536);
      return bytes;
    },
    canonical: async (file) => {
      canonical.push(file);
    },
    build,
    proof: { bindingSha256: "b".repeat(64), buildExpectationsSha256: sha(bytes) },
    spawnOriginal: (spec) => {
      calls.push(spec);
      const child = new EventEmitter();
      const stdout = new EventEmitter(),
        stderr = new EventEmitter(),
        stdin = Object.assign(new EventEmitter(), { end() {} });
      const original = Object.assign(child, { stdout, stderr, stdin });
      queueMicrotask(() => {
        if (spec.args.includes("--display") && !spec.args.includes("--entitlements"))
          stderr.emit(
            "data",
            Buffer.from("TeamIdentifier=TEAM123\nCDHash=" + manifest.helper.cdhash + "\n"),
          );
        stdout.emit("end");
        stderr.emit("end");
        child.emit("exit", 0, null);
        child.emit("close", 0, null);
      });
      return original;
    },
  };
  const token = /** @type {import('../src/daemon/rea-runtime.js').ValidatedRuntime} */ (
    Object.freeze({})
  );
  let resolves = 0,
    describes = 0;
  /** @type {Dependencies} */ const deps = {
    createSignatureAttestor,
    resolvePackagedReaRuntime: async (input, expected, attestation) => {
      resolves++;
      assert.deepEqual(input, {
        resourcesPath: resources,
        nodeExecPath: helper,
        platform: "darwin",
        arch: "arm64",
      });
      assert.equal(expected.productName, "App");
      assert(attestation);
      const result = await attestation.verifySignatures({
        appRoot: root,
        manifestSha256: digest,
        helperPath: helper,
        frameworkPath:
          root + "/Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework",
        nativePaths: [
          resources + "/rea/native/darwin-arm64/observer",
          resources + "/rea/native/darwin-arm64/group-observer",
        ],
        expectedTeamId: "TEAM123",
        policy: "rea-native-minimal-v1",
        manifest,
      });
      return result.verified
        ? { state: "configured", runtime: token }
        : { state: "unavailable", reason: "signature_unverified" };
    },
    describeRuntime: (runtime) => {
      assert.equal(runtime, token);
      describes++;
      return {
        version: "6.5.0",
        platform: "darwin-arm64",
        resourceDigest: digest,
        adapterVersion: "owned-static-v1",
      };
    },
  };
  const trust = {
    resourcesPath: resources,
    nodeExecPath: helper,
    platform: "darwin",
    arch: "arm64",
  };
  return {
    admission,
    ports,
    deps,
    build,
    bytes,
    calls,
    tracked,
    canonical,
    trust,
    token,
    manifest,
    setClock: (/** @type {number} */ n) => {
      clock = n;
    },
    cancel: () => {
      cancelled = true;
    },
    resolves: () => resolves,
    describes: () => describes,
  };
}
test("real Stage A fixed originals: initial/pre drain then post fresh ledger,39 cumulative", async () => {
  const f = setup(),
    session = await createBindingSession(f.admission, f.ports, f.deps);
  assert.equal(f.canonical.length, 7);
  await session.resolve(f.trust);
  await session.resolve(f.trust);
  const pre = await session.join(91000);
  assert(pre.joined);
  assert.equal(pre.attestation?.spent, 26);
  f.cancel();
  f.setClock(82000);
  await session.resolve(f.trust);
  const post = await session.join(91000);
  assert(post.joined);
  assert.equal(post.attestation?.spent, 39);
  assert.equal(pre.attestation?.spent, 26);
  assert.equal(f.calls.length, 39);
  assert.equal(f.describes(), 3);
  assert.equal(session.receipt()?.incomplete, false);
  assert.equal((await session.join(91000)).attestation?.spent, 39);
  await assert.rejects(session.resolve(f.trust));
  assert.equal(f.calls.length, 39);
});
test("2A unavailable is sticky unknown IO even when its transaction settled; no fake FD proof", async () => {
  const f = setup();
  f.deps.resolvePackagedReaRuntime = async () => ({
    state: "unavailable",
    reason: "bundle_missing",
  });
  const session = await createBindingSession(f.admission, f.ports, f.deps);
  await assert.rejects(session.resolve(f.trust));
  const joined = await session.join(91000);
  assert.equal(joined.joined, false);
  assert.equal(joined.uncertain, true);
  assert.equal(joined.pendingIO, 0);
  assert.equal(session.receipt()?.incomplete, true);
  await assert.rejects(session.resolve(f.trust));
  assert.equal(f.calls.length, 0);
});
test("construction validates exact bytes and derived Helper before any tool authority", async () => {
  for (const mutate of [
    (/** @type {ReturnType<typeof setup>} */ f) => {
      f.ports.proof.buildExpectationsSha256 = "c".repeat(64);
    },
    (/** @type {ReturnType<typeof setup>} */ f) => {
      f.admission.nodeExecPath = "/owned/arbitrary";
    },
    (/** @type {ReturnType<typeof setup>} */ f) => {
      f.build.teamId = "OTHER";
    },
    (/** @type {ReturnType<typeof setup>} */ f) => {
      f.admission.jobRoot = "/owned/App.app/job";
    },
  ]) {
    const f = setup();
    mutate(f);
    await assert.rejects(createBindingSession(f.admission, f.ports, f.deps));
    assert.equal(f.calls.length, 0);
  }
});
test("configured token is described unchanged; wrong description never accepted", async () => {
  const f = setup();
  f.deps.describeRuntime = () => ({
    version: "6.5.0",
    platform: "darwin-arm64",
    adapterVersion: "owned-static-v1",
    resourceDigest: "c".repeat(64),
  });
  const session = await createBindingSession(f.admission, f.ports, f.deps);
  await assert.rejects(session.resolve(f.trust));
  await assert.rejects(session.resolve(f.trust));
  assert.equal(f.calls.length, 13);
});
test("work cancellation before resolve admits no tool; post cannot extend hard end", async () => {
  const f = setup(),
    session = await createBindingSession(f.admission, f.ports, f.deps);
  f.cancel();
  await assert.rejects(session.resolve(f.trust));
  assert.equal(f.calls.length, 0);
  const g = setup(),
    other = await createBindingSession(g.admission, g.ports, g.deps);
  await other.resolve(g.trust);
  await other.resolve(g.trust);
  await other.join(91000);
  g.setClock(91000);
  await assert.rejects(other.resolve(g.trust));
  assert.equal(g.calls.length, 26);
});
test("resolved work answer after original work deadline is refused; retained transaction drains", async () => {
  const f = setup(),
    real = f.deps.resolvePackagedReaRuntime;
  f.deps.resolvePackagedReaRuntime = async (...args) => {
    const result = await real(...args);
    f.setClock(81000);
    return result;
  };
  const session = await createBindingSession(f.admission, f.ports, f.deps);
  await assert.rejects(session.resolve(f.trust));
  assert.equal(f.describes(), 0);
  assert.equal((await session.join(91000)).joined, true);
});
test("pending2A work timeout stays retained and cannot silently clean or admit another resolve", async () => {
  const f = setup();
  let release = () => {};
  /** @type {Promise<Awaited<ReturnType<Dependencies['resolvePackagedReaRuntime']>>>} */ const original =
    new Promise((resolve) => {
      release = () => resolve({ state: "unavailable", reason: "bundle_missing" });
    });
  f.deps.resolvePackagedReaRuntime = () => original;
  const g = setup();
  g.deps.resolvePackagedReaRuntime = () => original;
  const normal = g.ports.wait;
  g.ports.wait = async (p, end) => {
    if (p === original) {
      g.setClock(end);
      throw Error("deadline");
    }
    return normal(p, end);
  };
  const owned = await createBindingSession(g.admission, g.ports, g.deps);
  await assert.rejects(owned.resolve(g.trust));
  await assert.rejects(owned.resolve(g.trust));
  const result = await owned.join(91000);
  assert.equal(result.joined, false);
  assert.equal(result.pendingIO, 1);
  assert.equal(result.uncertain, true);
  release();
  await original;
  assert.equal(owned.receipt()?.incomplete, true);
});
test("overlapping resolve poisons in-flight acceptance; caller mutation cannot redirect already-started IO", async () => {
  const f = setup(),
    real = f.deps.resolvePackagedReaRuntime;
  let release = () => {};
  const gate = new Promise((resolve) => {
    release = () => resolve(undefined);
  });
  f.deps.resolvePackagedReaRuntime = async (...args) => {
    await gate;
    return real(...args);
  };
  const session = await createBindingSession(f.admission, f.ports, f.deps);
  const first = session.resolve(f.trust);
  void first.catch(() => undefined);
  await assert.rejects(session.resolve(f.trust));
  f.admission.resourcesPath = "/other";
  f.build.productName = "Other";
  release();
  await assert.rejects(first);
  assert.equal(f.describes(), 0);
});
test("construction snapshots supplied build primitives before the first await", async () => {
  const f = setup();
  let release = () => {};
  f.ports.readStable = () =>
    new Promise((resolve) => {
      release = () => resolve(f.bytes);
    });
  const original = createBindingSession(f.admission, f.ports, f.deps);
  void original.catch(() => undefined);
  f.build.teamId = "MUTATED";
  f.build.productName = "Other";
  release();
  const session = await original;
  await session.resolve(f.trust);
  assert.equal(f.calls.length, 13);
});
test("original EPIPE failure remains owned through exact normal close before resolving unavailable", async () => {
  const f = setup();
  /** @type {(() => void)[]} */
  const finishers = [];
  f.ports.spawnOriginal = (spec) => {
    f.calls.push(spec);
    const child = new EventEmitter(),
      stdout = new EventEmitter(),
      stderr = new EventEmitter();
    const stdin = Object.assign(new EventEmitter(), {
      end() {
        queueMicrotask(() => stdin.emit("error", Error("SECRET-SENTINEL")));
      },
    });
    finishers.push(() => {
      stdout.emit("end");
      stderr.emit("end");
      child.emit("exit", 0, null);
      child.emit("close", 0, null);
    });
    return Object.assign(child, { stdout, stderr, stdin });
  };
  const session = await createBindingSession(f.admission, f.ports, f.deps);
  let settled = false;
  const result = session.resolve(f.trust);
  void result.then(
    () => {
      settled = true;
      return undefined;
    },
    () => {
      settled = true;
      return undefined;
    },
  );
  for (let i = 0; i < 12; i++) await Promise.resolve();
  assert.equal(settled, false);
  // Signature verification runs its two target workflows concurrently (840bd45c).
  assert.equal(f.calls.length, 2);
  for (const finish of finishers) finish();
  await assert.rejects(result);
  assert.equal(f.calls.length, 2);
  const joined = await session.join(91000);
  assert.equal(joined.uncertain, true);
  assert.equal(joined.pendingIO, 0);
  assert(!JSON.stringify(session.receipt()).includes("SECRET-SENTINEL"));
});
test("retains one original pending generation drain and refuses post until it genuinely settles", async () => {
  const f = setup();
  let release = () => {};
  /** @type {Promise<Awaited<ReturnType<ReturnType<Dependencies['createSignatureAttestor']>['join']>>>} */
  const gate = new Promise((resolve) => {
    release = () =>
      resolve({
        joined: true,
        uncertain: false,
        pendingOriginals: 0,
        pendingStreams: 0,
        failure: null,
      });
  });
  f.deps.createSignatureAttestor = (input) => {
    const actual = createSignatureAttestor(input);
    return { ...actual, join: () => gate };
  };
  const session = await createBindingSession(f.admission, f.ports, f.deps);
  await session.resolve(f.trust);
  await session.resolve(f.trust);
  const original = session.join(91000);
  const repeated = session.join(91000);
  void repeated.catch(() => undefined);
  await assert.rejects(session.resolve(f.trust));
  release();
  assert.equal((await original).joined, true);
  assert.equal((await repeated).joined, true);
  await assert.rejects(session.resolve(f.trust));
  assert.equal(f.calls.length, 26);
});
test("late 2A unavailable still records unknown FD cleanup after work view already rejected", async () => {
  const f = setup();
  let release = () => {};
  /** @type {Promise<Awaited<ReturnType<Dependencies['resolvePackagedReaRuntime']>>>} */ const original =
    new Promise((resolve) => {
      release = () => resolve({ state: "unavailable", reason: "signature_unverified" });
    });
  f.deps.resolvePackagedReaRuntime = () => original;
  const normal = f.ports.wait;
  f.ports.wait = async (p, end) => {
    if (p === original && end === 81000) {
      f.setClock(end);
      throw Error("deadline");
    }
    return normal(p, end);
  };
  const session = await createBindingSession(f.admission, f.ports, f.deps);
  await assert.rejects(session.resolve(f.trust));
  release();
  await original;
  const cleanup = await session.join(91000);
  assert.equal(cleanup.pendingIO, 0);
  assert.equal(cleanup.uncertain, true);
  assert.equal(cleanup.joined, false);
});
test("cached completed drain cannot report clean after hard end without reacquiring tools", async () => {
  const f = setup(),
    session = await createBindingSession(f.admission, f.ports, f.deps);
  await session.resolve(f.trust);
  assert.equal((await session.join(91000)).joined, true);
  const before = f.calls.length;
  f.setClock(91000);
  const late = await session.join(91000);
  assert.equal(late.joined, false);
  assert.equal(late.uncertain, true);
  assert.equal(f.calls.length, before);
});
test("a tighter join view respects its deadline while retaining the original delegate join", async () => {
  const f = setup();
  let release = () => {},
    joins = 0;
  /** @type {Promise<Awaited<ReturnType<ReturnType<Dependencies['createSignatureAttestor']>['join']>>>} */
  const gate = new Promise((resolve) => {
    release = () =>
      resolve({
        joined: true,
        uncertain: false,
        pendingOriginals: 0,
        pendingStreams: 0,
        failure: null,
      });
  });
  f.deps.createSignatureAttestor = (input) => {
    const actual = createSignatureAttestor(input);
    return {
      ...actual,
      join: () => {
        joins++;
        return gate;
      },
    };
  };
  const normal = f.ports.wait;
  f.ports.wait = async (p, end) => {
    if (end === 2000) {
      f.setClock(2000);
      throw Error("deadline");
    }
    return normal(p, end);
  };
  const session = await createBindingSession(f.admission, f.ports, f.deps);
  await session.resolve(f.trust);
  const first = session.join(91000);
  void first.catch(() => undefined);
  for (let i = 0; i < 4; i++) await Promise.resolve();
  assert.equal(joins, 1);
  const tighter = session.join(2000);
  void tighter.catch(() => undefined);
  // Release after the tight view had an opportunity to fail; no second delegate acquisition.
  let viewSettled = false;
  void tighter.then(() => {
    viewSettled = true;
    return undefined;
  });
  for (let i = 0; i < 4; i++) await Promise.resolve();
  assert.equal(viewSettled, true);
  assert.equal((await tighter).joined, false);
  assert.equal(joins, 1);
  release();
  assert.equal((await first).joined, false);
  assert.equal(joins, 1);
});
test("actual2A boundary consumes exactly RuntimeExpectations fields", async () => {
  const f = setup(),
    real = f.deps.resolvePackagedReaRuntime;
  f.deps.resolvePackagedReaRuntime = async (input, expected, attestation) => {
    assert.deepEqual(
      Object.keys(expected).sort(),
      [
        "productName",
        "teamId",
        "upstream",
        "patches",
        "runnerSourceInventorySha256",
        "native",
      ].sort(),
    );
    return real(input, expected, attestation);
  };
  const session = await createBindingSession(f.admission, f.ports, f.deps);
  await session.resolve(f.trust);
  assert.equal(f.calls.length, 13);
});

test("parent lane retains the same three phases and 39-original limit", async () => {
  const f = setup();
  const session = await createBindingSession(f.admission, f.ports, f.deps, "parent");
  for (let i = 0; i < 3; i++) await session.resolve(f.trust);
  const joined = await session.join(91000);
  assert.equal(joined.joined, true);
  assert.equal(joined.attestation?.lane, "parent");
  assert.equal(joined.attestation?.spent, 39);
  await assert.rejects(session.resolve(f.trust));
  assert.equal(f.calls.length, 39);
});

test("invalid trusted lane refuses before IO or attestor construction", async () => {
  const f = setup();
  await assert.rejects(
    createBindingSession(f.admission, f.ports, f.deps, /** @type {never} */ ("other")),
  );
  assert.equal(f.calls.length, 0);
  assert.equal(f.canonical.length, 0);
});
