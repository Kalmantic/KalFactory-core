import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRuntimeFactory } from "./runtime-binding.mjs";
const hash = (b) => createHash("sha256").update(b).digest("hex");
function fixture() {
  let clock = 1000,
    cancelled = false;
  const calls = [];
  const binding = Buffer.from("inert reviewed module"),
    build = Buffer.from(
      JSON.stringify({
        schemaVersion: 1,
        bindingVersion: "runtime-binding-v1",
        profileVersion: "owned-static-attestation-v2",
        budgetPolicy: "parent39-child39-v1",
        parentBootstrapPolicy: "owned-root1-plus-parent39-v1",
      }),
    );
  const manifest = Buffer.from(
    JSON.stringify({
      inventory: [
        { path: "runtime-binding-v1/binding.mjs", bytes: binding.length, sha256: hash(binding) },
        {
          path: "runtime-binding-v1/build-expectations.json",
          bytes: build.length,
          sha256: hash(build),
        },
      ],
    }),
  );
  const input = {
    schemaVersion: 1,
    jobRoot: "/owned/job",
    descriptorSha256: "a".repeat(64),
    jobId: "job",
    nonce: "nonce",
    owner: { installId: "i", hostId: "h", workspaceId: "w" },
    resourceDigest: hash(manifest),
    originalEnd: 91000,
    workEnd: 81000,
    uid: 501,
    resourcesPath: "/owned/Test.app/Contents/Resources",
    nodeExecPath: "/owned/Test.app/Contents/Frameworks/Test Helper.app/Contents/MacOS/Test Helper",
    platform: "darwin",
    arch: "arm64",
  };
  const trust = {
    resourcesPath: input.resourcesPath,
    nodeExecPath: input.nodeExecPath,
    platform: input.platform,
    arch: input.arch,
  };
  const clocks = {
    now: () => clock,
    cancelled: () => cancelled,
    wait: async (p, end) => {
      assert(clock < end);
      return await p;
    },
    spawnOriginal: () => {
      throw Error("must-not-spawn");
    },
  };
  let joins = 0;
  const delegate = {
    resolve: async () => ({
      resourceDigest: input.resourceDigest,
      version: "6.5.0",
      adapterVersion: "owned-static-v1",
    }),
    join: async () => {
      joins++;
      return { joined: true, uncertain: false, pendingIO: 0, attestation: null };
    },
    receipt: () => null,
  };
  const io = {
    canonical: async (file) => {
      calls.push(["canonical", file]);
    },
    readStable: async (file) => {
      calls.push(["read", file]);
      if (file.endsWith("runtime-manifest.json")) return manifest;
      if (file.endsWith("build-expectations.json")) return build;
      return binding;
    },
    importModule: async (url) => {
      calls.push(["import", url]);
      return {
        bindingVersion: "runtime-binding-v1",
        createParentSession: () => {
          throw Error("child-must-not-call-parent");
        },
        createSession: (admission) => {
          assert(Object.isFrozen(admission) && Object.isFrozen(admission.owner));
          return delegate;
        },
      };
    },
  };
  return {
    input,
    trust,
    clocks,
    io,
    delegate,
    calls,
    factory: () => createRuntimeFactory(clocks, io),
    setClock: (n) => (clock = n),
    cancel: () => (cancelled = true),
    joins: () => joins,
  };
}
test("factory inert until validated admission; fixed module namespace, immutable admission and exactly3 phases", async () => {
  const f = fixture(),
    factory = f.factory();
  assert.equal(f.calls.length, 0);
  const session = await factory.create(f.input);
  assert.equal(f.calls.filter(([type]) => type === "import").length, 1);
  const admitted = f.input.resourceDigest;
  f.input.owner.workspaceId = "mutated";
  assert.equal((await session.resolve(f.trust)).resourceDigest, admitted);
  await session.resolve(f.trust);
  f.cancel();
  f.setClock(85000);
  await session.resolve(f.trust);
  await assert.rejects(session.resolve(f.trust), /unavailable/);
  assert.equal((await factory.join(91000)).joined, true);
  assert.equal(f.joins(), 1);
  assert.equal(factory.receipt().owner.workspaceId, "w");
});
test("wrong root, namespace, missing module and byte drift refuse without any process", async () => {
  const root = fixture();
  root.input.jobRoot = "/owned/Test.app/job";
  await assert.rejects(root.factory().create(root.input));
  assert.equal(root.calls.length, 0);
  const drift = fixture();
  drift.io.readStable = async () => Buffer.from("mismatch");
  await assert.rejects(drift.factory().create(drift.input));
  assert.equal(drift.calls.filter(([type]) => type === "import").length, 0);
  const namespace = fixture();
  namespace.io.importModule = async () => ({
    bindingVersion: "wrong",
    createParentSession: () => {
      throw Error("child-must-not-call-parent");
    },
    createSession: () => namespace.delegate,
  });
  await assert.rejects(namespace.factory().create(namespace.input));
  const missing = fixture();
  missing.io.canonical = async () => {
    throw Error("ENOENT_SECRET");
  };
  await assert.rejects(
    missing.factory().create(missing.input),
    (e) => e.message === "runtime-binding-unavailable",
  );
});
test("late import and session creation keep exact originals retained after work deadline", async () => {
  for (const stage of ["import", "create"]) {
    const f = fixture();
    let release;
    const original = new Promise((resolve) => {
      release = resolve;
    });
    const namespace = {
      bindingVersion: "runtime-binding-v1",
      createParentSession: () => {
        throw Error("child-must-not-call-parent");
      },
      createSession: () => (stage === "create" ? original : f.delegate),
    };
    f.io.importModule = async () => (stage === "import" ? original : namespace);
    let calls = 0;
    f.clocks.wait = async (p, _end) => {
      calls++;
      if (calls === (stage === "import" ? 5 : 6)) {
        f.setClock(81000);
        throw Error("deadline");
      }
      return await p;
    };
    const factory = f.factory();
    await assert.rejects(factory.create(f.input));
    assert.equal(factory.receipt().incomplete, true);
    let joined = false;
    const actual = factory.join(91000);
    void actual.then(() => {
      joined = true;
      return undefined;
    });
    for (let i = 0; i < 5; i++) await Promise.resolve();
    assert.equal(joined, false);
    release(stage === "import" ? namespace : f.delegate);
    assert.equal((await actual).joined, true);
    assert.equal(factory.receipt().incomplete, false);
  }
});
test("unresolved acquisition and sync construction uncertainty never manufacture clean completion", async () => {
  const f = fixture();
  f.io.importModule = async () => new Promise(() => {});
  let count = 0;
  f.clocks.wait = async (p, end) => {
    if (++count >= 5) {
      f.setClock(end);
      throw Error("deadline");
    }
    return await p;
  };
  const factory = f.factory();
  await assert.rejects(factory.create(f.input));
  const result = await factory.join(91000);
  assert.equal(result.joined, false);
  assert.equal(result.uncertain, true);
  assert.equal(factory.receipt().incomplete, true);
  const g = fixture();
  g.io.importModule = async () => ({
    bindingVersion: "runtime-binding-v1",
    createParentSession: () => {
      throw Error("child-must-not-call-parent");
    },
    createSession: () => {
      throw Error("SECRET");
    },
  });
  const unknown = g.factory();
  await assert.rejects(unknown.create(g.input));
  assert.equal((await unknown.join(91000)).uncertain, true);
});
test("work cancellation blocks pre-work, while post verification is hard-end bounded; no session resurrection", async () => {
  const f = fixture(),
    factory = f.factory(),
    session = await factory.create(f.input);
  await session.resolve(f.trust);
  f.cancel();
  await assert.rejects(session.resolve(f.trust));
  await assert.rejects(session.resolve(f.trust));
  assert.equal((await factory.join(91000)).joined, true);
  const early = fixture();
  early.cancel();
  await assert.rejects(early.factory().create(early.input));
  assert.equal(early.calls.length, 0);
});

test("pending session join keeps exact original slot after a rejected view; no repeated join acquisition", async () => {
  const f = fixture();
  let finish,
    calls = 0;
  const original = new Promise((resolve) => {
    finish = resolve;
  });
  f.delegate.join = () => {
    calls++;
    return original;
  };
  const factory = f.factory();
  await factory.create(f.input);
  const actualWait = f.clocks.wait;
  let rejectView = true;
  f.clocks.wait = async (p, end) => {
    if (p === original && rejectView) {
      rejectView = false;
      throw Error("deadline-view");
    }
    return actualWait(p, end);
  };
  const first = await factory.join(90000);
  assert.equal(first.joined, false);
  assert.equal(first.pendingIO, 1);
  assert.equal(factory.receipt().incomplete, true);
  const second = factory.join(91000);
  for (let i = 0; i < 4; i++) await Promise.resolve();
  assert.equal(calls, 1);
  finish({ joined: true, uncertain: false, pendingIO: 0, attestation: null });
  await second;
  assert.equal(calls, 1);
  assert.equal(factory.receipt().incomplete, true);
});
test("malformed acquired construction stays uncertain even after promise settles", async () => {
  const f = fixture();
  f.io.importModule = async () => ({
    bindingVersion: "runtime-binding-v1",
    createParentSession: () => {
      throw Error("child-must-not-call-parent");
    },
    createSession: async () => null,
  });
  const factory = f.factory();
  await assert.rejects(factory.create(f.input));
  assert.equal((await factory.join(91000)).uncertain, true);
});

test("initial/pre drain permits fixed post generation; repeated final drain retains same original", async () => {
  const f = fixture();
  let resolves = 0,
    drains = 0;
  f.delegate.resolve = async () => {
    resolves++;
    return {
      resourceDigest: f.input.resourceDigest,
      version: "6.5.0",
      adapterVersion: "owned-static-v1",
    };
  };
  f.delegate.join = async () => {
    drains++;
    return { joined: true, uncertain: false, pendingIO: 0, attestation: null };
  };
  f.delegate.receipt = () => ({ attestation: { spent: resolves } });
  const factory = f.factory(),
    session = await factory.create(f.input);
  await session.resolve(f.trust);
  await session.resolve(f.trust);
  await factory.join(91000);
  assert.equal(drains, 1);
  await session.resolve(f.trust);
  await factory.join(91000);
  await factory.join(91000);
  assert.equal(drains, 2);
  assert.equal(factory.receipt().attestation.spent, 3);
});

test("private receipt is flat and join exposes Stage A ledger, not whole binding receipt", async () => {
  const f = fixture();
  const { createSignatureAttestor } = await import("../rea-attestation/signatures.mjs");
  const app = "/owned/Test.app",
    resources = app + "/Contents/Resources";
  const attestor = createSignatureAttestor({
    roots: {
      appRoot: app,
      resourcesRoot: resources,
      helperPath: f.input.nodeExecPath,
      frameworkPath:
        app + "/Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework",
      nativeIdentityPath: resources + "/rea/native/darwin-arm64/observer",
      nativeGroupPath: resources + "/rea/native/darwin-arm64/group-observer",
      jobRoot: f.input.jobRoot,
    },
    proof: {
      resourceDigest: f.input.resourceDigest,
      bindingSha256: "a".repeat(64),
      buildExpectationsSha256: "b".repeat(64),
      jobId: "job",
      nonce: "nonce",
      owner: f.input.owner,
    },
    productName: "Test",
    teamId: "TEAM",
    lane: "child",
    originalEnd: 91000,
    ports: { ...f.clocks, aborted: () => false },
  });
  const ledger = attestor.receipt();
  f.delegate.receipt = () => ({ attestation: ledger });
  const factory = f.factory();
  await factory.create(f.input);
  const joined = await factory.join(91000);
  assert.equal(joined.attestation, ledger);
  assert.equal(joined.attestation.lane, "child");
  const receipt = factory.receipt();
  assert.equal(receipt.resourceDigest, f.input.resourceDigest);
  assert.equal(receipt.attestation, ledger);
  assert.equal(receipt.bindingVersion, "runtime-binding-v1");
  assert.equal("proof" in receipt, false);
  assert.equal("session" in receipt, false);
  assert.equal(receipt.diagnosticFailed, false);
});

test("contradictory delegated cleanup evidence is never treated as joined", async () => {
  const f = fixture();
  f.delegate.join = async () => ({
    joined: true,
    uncertain: false,
    pendingIO: 1,
    attestation: null,
  });
  const factory = f.factory();
  await factory.create(f.input);
  const result = await factory.join(91000);
  assert.equal(result.joined, false);
  assert.equal(result.uncertain, true);
});

test("pending or timed-out prior drain refuses post admission without replacing original", async () => {
  const f = fixture();
  let release,
    calls = 0;
  const original = new Promise((resolve) => {
    release = resolve;
  });
  f.delegate.join = () => {
    calls++;
    return original;
  };
  const factory = f.factory(),
    session = await factory.create(f.input);
  await session.resolve(f.trust);
  await session.resolve(f.trust);
  const wait = f.clocks.wait;
  let reject = true;
  f.clocks.wait = async (p, end) => {
    if (p === original && reject) {
      reject = false;
      throw Error("deadline");
    }
    return wait(p, end);
  };
  await factory.join(90000);
  await assert.rejects(session.resolve(f.trust));
  const second = factory.join(91000);
  for (let i = 0; i < 4; i++) await Promise.resolve();
  assert.equal(calls, 1);
  release({ joined: true, uncertain: false, pendingIO: 0, attestation: null });
  await second;
  assert.equal(calls, 1);
  assert.equal(factory.receipt().incomplete, true);
});

test("an actively pending drain refuses overlapping post work before acquisition", async () => {
  const f = fixture();
  let release;
  const original = new Promise((resolve) => {
    release = resolve;
  });
  f.delegate.join = () => original;
  const factory = f.factory(),
    session = await factory.create(f.input);
  await session.resolve(f.trust);
  await session.resolve(f.trust);
  const actual = factory.join(91000);
  for (let i = 0; i < 4; i++) await Promise.resolve();
  await assert.rejects(session.resolve(f.trust));
  release({ joined: true, uncertain: false, pendingIO: 0, attestation: null });
  await actual;
  await assert.rejects(session.resolve(f.trust));
});

test("asynchronously rejected construction is acquisition-unknown and cannot join clean", async () => {
  const f = fixture();
  f.io.importModule = async () => ({
    bindingVersion: "runtime-binding-v1",
    createParentSession: () => {
      throw Error("child-must-not-call-parent");
    },
    createSession: async () => {
      await Promise.resolve();
      throw Error("SECRET_UNKNOWN_ACQUISITION");
    },
  });
  const factory = f.factory();
  await assert.rejects(factory.create(f.input), (e) => e.message === "runtime-binding-unavailable");
  const result = await factory.join(91000);
  assert.equal(result.joined, false);
  assert.equal(result.uncertain, true);
  assert.equal(factory.receipt().incomplete, true);
  assert(!JSON.stringify(factory.receipt()).includes("SECRET"));
});
