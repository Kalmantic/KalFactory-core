import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createSignatureAttestor } from "./signatures.mjs";
import { canonicalEntitlements } from "./entitlements.mjs";
const hash = "a".repeat(64),
  cd = "b".repeat(40),
  team = "TEAM123";
function setup(hook = () => {}) {
  let clock = 1000;
  const children = [],
    calls = [];
  const roots = {
    appRoot: "/owned/Test.app",
    resourcesRoot: "/owned/Test.app/Contents/Resources",
    helperPath: "/owned/Test.app/Contents/Frameworks/Test Helper.app/Contents/MacOS/Test Helper",
    frameworkPath:
      "/owned/Test.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework",
    nativeIdentityPath: "/owned/Test.app/Contents/Resources/rea/native/darwin-arm64/observer",
    nativeGroupPath: "/owned/Test.app/Contents/Resources/rea/native/darwin-arm64/group-observer",
    jobRoot: "/jobs/one",
  };
  const proof = {
    resourceDigest: hash,
    bindingSha256: hash,
    buildExpectationsSha256: hash,
    jobId: "job",
    nonce: "nonce",
    owner: { installId: "install", hostId: "host", workspaceId: "workspace" },
  };
  const id = { cdhash: cd, teamId: team, entitlementsSha256: canonicalEntitlements("").sha256 };
  const request = {
    appRoot: roots.appRoot,
    manifestSha256: hash,
    helperPath: roots.helperPath,
    frameworkPath: roots.frameworkPath,
    nativePaths: [roots.nativeIdentityPath, roots.nativeGroupPath],
    expectedTeamId: team,
    policy: "rea-native-minimal-v1",
    manifest: {
      helper: { ...id, relativePath: "Frameworks/Test Helper.app/Contents/MacOS/Test Helper" },
      framework: {
        cdhash: cd,
        teamId: team,
        relativePath: "Frameworks/Electron Framework.framework/Versions/A/Electron Framework",
      },
      native: [
        { ...id, role: "identity", path: "native/darwin-arm64/observer" },
        { ...id, role: "group", path: "native/darwin-arm64/group-observer" },
      ],
      signing: { outerTeamId: team },
    },
  };
  const ports = {
    now: () => clock,
    aborted: () => false,
    wait: async (p, end) => {
      assert(clock < end);
      return await p;
    },
    spawnOriginal: (spec) => {
      calls.push(spec);
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.stdin = new EventEmitter();
      child.stdin.end = () => {};
      children.push(child);
      hook({ spec, child, index: calls.length, request, ports, setClock: (n) => (clock = n) });
      queueMicrotask(() => {
        if (child.suppress) return;
        if (spec.args.includes("--display") && !spec.args.includes("--entitlements"))
          child.stderr.emit(
            "data",
            Buffer.from(child.display ?? `TeamIdentifier=${team}\nCDHash=${cd}\n`),
          );
        child.stdout.emit("end");
        child.stderr.emit("end");
        child.emit("exit", child.exitCode ?? 0, child.signal ?? null);
        child.emit("close", child.exitCode ?? 0, child.signal ?? null);
      });
      return child;
    },
  };
  const attestor = createSignatureAttestor({
    roots,
    proof,
    productName: "Test",
    teamId: team,
    lane: "parent",
    originalEnd: 91000,
    ports,
  });
  return { attestor, request, calls, ports, children, setClock: (n) => (clock = n) };
}
test("actual fixed13 vectors and 39 cumulative attempts; snapshots and privateledger frozen", async () => {
  const f = setup(({ index, request }) => {
    if (index === 1)
      queueMicrotask(() => {
        request.manifest.helper.cdhash = "c".repeat(40);
      });
  });
  assert.equal((await f.attestor.verifySignatures(f.request)).verified, true);
  assert.equal(f.calls.length, 13);
  assert.deepEqual(f.calls[0].args.slice(0, -1), [
    "--verify",
    "--strict",
    "--verbose=0",
    "--test-requirement",
    `=anchor apple generic and certificate leaf[subject.OU] = "${team}"`,
  ]);
  f.request.manifest.helper.cdhash = cd;
  assert.equal((await f.attestor.verifySignatures(f.request)).verified, true);
  assert.equal((await f.attestor.verifySignatures(f.request)).verified, true);
  assert.equal(f.calls.length, 39);
  assert.equal((await f.attestor.verifySignatures(f.request)).verified, false);
  assert.equal(f.calls.length, 39);
  const r = f.attestor.receipt();
  assert.equal(r.spent, 39);
  assert(Object.isFrozen(r.attempts[0]));
  assert.equal((await f.attestor.join(91000)).joined, true);
});
test("nonzero verification and secret signal never authenticate; failed lane cannot retry", async () => {
  const f = setup(({ child }) => {
    child.exitCode = 1;
  });
  assert.equal((await f.attestor.verifySignatures(f.request)).verified, false);
  const n = f.calls.length;
  await f.attestor.verifySignatures(f.request);
  assert.equal(f.calls.length, n);
  assert(!JSON.stringify(f.attestor.receipt()).includes("SENTINEL"));
});
test("spawn throw unknown, bind failure and async EPIPE retain original join", async () => {
  const f = setup();
  f.ports.spawnOriginal = () => {
    throw Error("SENTINEL_SECRET");
  };
  assert.equal((await f.attestor.verifySignatures(f.request)).verified, false);
  assert.equal((await f.attestor.join(91000)).uncertain, true);
  assert(!JSON.stringify(f.attestor.receipt()).includes("SENTINEL"));
  const b = setup(({ child, ports }) => {
    child.stdout.on = () => {
      throw Error("SENTINEL");
    };
    ports.wait = async () => {
      throw Error("deadline");
    };
  });
  assert.equal((await b.attestor.verifySignatures(b.request)).verified, false);
  assert.equal((await b.attestor.join(91000)).uncertain, true);
  const e = setup(({ child }) => {
    child.stdin.end = () => queueMicrotask(() => child.stdin.emit("error", Error("SENTINEL")));
  });
  assert.equal((await e.attestor.verifySignatures(e.request)).verified, false);
  assert.equal((await e.attestor.join(91000)).joined, true);
  assert.equal(e.attestor.receipt().attempts[0].failure, "stdin");
});
test("overlap refuses a second phase while two acquired targets cannot publish success", async () => {
  const f = setup();
  const original = f.attestor.verifySignatures(f.request);
  const second = await f.attestor.verifySignatures(f.request);
  assert.equal(second.verified, false);
  assert.equal((await original).verified, false);
  assert.equal(f.calls.length, 2);
  await f.attestor.join(91000);
});
test("pre-work/post deadlines fixed; cancellation, late settlement and missing close refuse", async () => {
  const f = setup();
  f.setClock(81000);
  assert.equal((await f.attestor.verifySignatures(f.request)).verified, false);
  assert.equal(f.calls.length, 0);
  const late = setup(({ ports, setClock }) => {
    ports.wait = async (p) => {
      const result = await p;
      setClock(81000);
      return result;
    };
  });
  assert.equal((await late.attestor.verifySignatures(late.request)).verified, false);
  assert.equal(late.calls.length, 2);
  const stuck = setup(({ child, ports, setClock }) => {
    child.suppress = true;
    ports.wait = async () => {
      setClock(91000);
      throw Error("SENTINEL");
    };
  });
  assert.equal((await stuck.attestor.verifySignatures(stuck.request)).verified, false);
  const joined = await stuck.attestor.join(91000);
  assert.equal(joined.joined, false);
  assert.equal(joined.pendingOriginals, 1);
  const cancel = setup();
  cancel.ports.aborted = () => true;
  assert.equal((await cancel.attestor.verifySignatures(cancel.request)).verified, false);
  assert.equal(cancel.calls.length, 0);
});

test("output bound, signal normalization and request mismatch remain closed and sticky", async () => {
  const cap = setup(({ child }) =>
    queueMicrotask(() => child.stdout.emit("data", Buffer.alloc(65537, 65))),
  );
  assert.equal((await cap.attestor.verifySignatures(cap.request)).verified, false);
  assert.equal(cap.attestor.receipt().attempts[0].failure, "output_limit");
  assert.equal(cap.attestor.receipt().attempts[0].stdoutBytes, 65536);
  const signal = setup(({ child }) => {
    child.signal = "SENTINEL_SECRET";
  });
  assert.equal((await signal.attestor.verifySignatures(signal.request)).verified, false);
  assert.equal(signal.attestor.receipt().attempts[0].signal, "other");
  assert(!JSON.stringify(signal.attestor.receipt()).includes("SENTINEL"));
  const mismatch = setup();
  mismatch.request.nativePaths[0] = "/arbitrary";
  assert.equal((await mismatch.attestor.verifySignatures(mismatch.request)).verified, false);
  assert.equal(mismatch.calls.length, 0);
});
test("post phase uses original end while initial/pre retain captured work end", async () => {
  const f = setup();
  assert.equal((await f.attestor.verifySignatures(f.request)).verified, true);
  assert.equal((await f.attestor.verifySignatures(f.request)).verified, true);
  f.setClock(85000);
  assert.equal((await f.attestor.verifySignatures(f.request)).verified, true);
  assert.equal(f.calls.length, 39);
});

test("real requirement, identity and canonical entitlement mismatches are distinct refusal boundaries", async () => {
  const requirement = setup(({ child }) => {
    child.exitCode = 1;
  });
  await requirement.attestor.verifySignatures(requirement.request);
  assert.equal(requirement.attestor.receipt().failure, "requirement");
  const identity = setup(({ child }) => {
    child.display = "TeamIdentifier=WRONG\nCDHash=" + cd + "\n";
  });
  assert.equal((await identity.attestor.verifySignatures(identity.request)).verified, false);
  assert.equal(identity.attestor.receipt().failure, "identity");
  const entitlement = setup(({ spec, child }) => {
    if (spec.args.includes("--entitlements"))
      queueMicrotask(() =>
        child.stdout.emit(
          "data",
          Buffer.from('<plist version="1.0"><dict><key>x</key><true/></dict></plist>'),
        ),
      );
  });
  assert.equal((await entitlement.attestor.verifySignatures(entitlement.request)).verified, false);
  assert.equal(entitlement.attestor.receipt().failure, "entitlements");
});
test("original close without stream EOF never proves verified or joined", async () => {
  const f = setup(({ child, ports }) => {
    child.suppress = true;
    queueMicrotask(() => {
      child.emit("exit", 0, null);
      child.emit("close", 0, null);
    });
    ports.wait = async () => {
      await Promise.resolve();
      throw Error("deadline");
    };
  });
  assert.equal((await f.attestor.verifySignatures(f.request)).verified, false);
  const receipt = f.attestor.receipt();
  assert.equal(receipt.attempts[0].closed, true);
  assert.equal(receipt.attempts[0].stdoutEnded, false);
  assert.equal((await f.attestor.join(91000)).joined, false);
});

test("verification failure remains pending until acquired original drains under original end", async () => {
  let release;
  const f = setup(({ child }) => {
    child.suppress = true;
    child.stdin.end = () => child.stdin.emit("error", Error("SECRET"));
    release = () => {
      child.stdout.emit("end");
      child.stderr.emit("end");
      child.emit("exit", 0, null);
      child.emit("close", 0, null);
    };
  });
  let settled = false;
  const actual = f.attestor.verifySignatures(f.request);
  void actual.then(() => {
    settled = true;
    return undefined;
  });
  for (let i = 0; i < 8; i++) await Promise.resolve();
  try {
    assert.equal(settled, false);
  } finally {
    release();
  }
  assert.equal((await actual).verified, false);
  assert.equal(f.attestor.receipt().incomplete, false);
});

test("captured phase deadline still rejects time crossed during spawn", async () => {
  const f = setup(({ index, setClock }) => {
    if (index === 1) setClock(81000);
  });
  assert.equal((await f.attestor.verifySignatures(f.request)).verified, false);
  assert.equal(f.calls.length, 1);
  assert.equal(f.attestor.receipt().failure, "deadline");
  assert.equal((await f.attestor.join(91000)).joined, true);
});
test("close and both ends without original exit remain incomplete and uncertain", async () => {
  const f = setup(({ child }) => {
    child.suppress = true;
    queueMicrotask(() => {
      child.stdout.emit("end");
      child.stderr.emit("end");
      child.emit("close", 0, null);
    });
  });
  assert.equal((await f.attestor.verifySignatures(f.request)).verified, false);
  assert.equal(f.attestor.receipt().incomplete, true);
  assert.equal((await f.attestor.join(91000)).uncertain, true);
});

test("normal tool taking over two seconds remains valid before captured phase end", async () => {
  const f = setup(({ index, setClock }) => {
    if (index === 1) setClock(3500);
  });
  assert.equal((await f.attestor.verifySignatures(f.request)).verified, true);
  assert.equal(f.calls.length, 13);
  assert.equal((await f.attestor.join(91000)).joined, true);
});
test("captured phase deadline crossed while binding still rejects and joins original", async () => {
  const f = setup(({ index, child, setClock }) => {
    if (index === 1)
      child.stdin.on = function (...args) {
        setClock(81000);
        return EventEmitter.prototype.on.apply(this, args);
      };
  });
  assert.equal((await f.attestor.verifySignatures(f.request)).verified, false);
  assert.equal(f.calls.length, 1);
  assert.equal(f.attestor.receipt().failure, "deadline");
  assert.equal((await f.attestor.join(91000)).joined, true);
});

function finishHeldOriginal(child) {
  if (child.released) return;
  child.released = true;
  child.stdout.emit("end");
  child.stderr.emit("end");
  child.emit("exit", child.exitCode ?? 0, null);
  child.emit("close", child.exitCode ?? 0, null);
}

async function drainHeldOriginals(children) {
  for (let round = 0; round < 5; round++) {
    for (const child of children) if (child.suppress) finishHeldOriginal(child);
    for (let tick = 0; tick < 16; tick++) await Promise.resolve();
  }
}

test("R30 fixed two target workflows overlap without a third acquisition", async () => {
  const f = setup(({ child, index }) => {
    if (index <= 2) child.suppress = true;
  });
  const pending = f.attestor.verifySignatures(f.request);
  for (let tick = 0; tick < 16; tick++) await Promise.resolve();
  try {
    assert.equal(f.calls.length, 2);
    assert.equal(f.calls[0].args.at(-1), f.request.appRoot);
    assert.equal(f.calls[1].args.at(-1), f.request.helperPath);
    assert.equal(f.attestor.receipt().attempts.length, 2);
  } finally {
    await drainHeldOriginals(f.children);
  }
  assert.equal((await pending).verified, true);
  assert.equal(f.attestor.receipt().spent, 13);
});

test("R30 target slot waits for close and both EOF before its next dependency", async () => {
  const f = setup(({ child, index }) => {
    if (index <= 2) child.suppress = true;
  });
  const pending = f.attestor.verifySignatures(f.request);
  for (let tick = 0; tick < 16; tick++) await Promise.resolve();
  try {
    assert.equal(f.calls.length, 2);
    const app = f.children[0];
    app.emit("exit", 0, null);
    app.emit("close", 0, null);
    for (let tick = 0; tick < 8; tick++) await Promise.resolve();
    assert.equal(f.calls.length, 2);
    app.stdout.emit("end");
    for (let tick = 0; tick < 8; tick++) await Promise.resolve();
    assert.equal(f.calls.length, 2);
    app.stderr.emit("end");
    app.released = true;
    for (let tick = 0; tick < 16; tick++) await Promise.resolve();
    assert(f.calls.length >= 3);
    assert.equal(f.calls[2].args.at(-1), f.request.appRoot);
  } finally {
    await drainHeldOriginals(f.children);
  }
  assert.equal((await pending).verified, true);
});

test("R30 first failure remains sticky while the other original drains", async () => {
  const f = setup(({ child, index }) => {
    if (index <= 2) child.suppress = true;
    if (index === 1) child.exitCode = 1;
  });
  let settled = false;
  const pending = f.attestor.verifySignatures(f.request);
  void pending.then(() => {
    settled = true;
    return undefined;
  });
  for (let tick = 0; tick < 16; tick++) await Promise.resolve();
  try {
    assert.equal(f.calls.length, 2);
    finishHeldOriginal(f.children[0]);
    for (let tick = 0; tick < 16; tick++) await Promise.resolve();
    assert.equal(f.attestor.receipt().failure, "requirement");
    assert.equal(f.calls.length, 2);
    assert.equal(settled, false);
  } finally {
    await drainHeldOriginals(f.children);
  }
  assert.equal((await pending).verified, false);
  assert.equal(f.attestor.receipt().failure, "requirement");
  assert.equal(f.attestor.receipt().incomplete, false);
});

test("R30 three phases retain thirteen exact commands and contiguous dispatch ordinals each", async () => {
  const f = setup();
  for (let phase = 0; phase < 3; phase++)
    assert.equal((await f.attestor.verifySignatures(f.request)).verified, true);
  const receipt = f.attestor.receipt();
  assert.deepEqual(receipt.phases, ["initial", "pre", "post"]);
  assert.equal(receipt.spent, 39);
  assert.deepEqual(
    receipt.attempts.map((attempt) => attempt.ordinal),
    Array.from({ length: 39 }, (_, index) => index + 1),
  );
  for (const phase of ["initial", "pre", "post"]) {
    const rows = receipt.attempts.filter((attempt) => attempt.phase === phase);
    assert.equal(rows.length, 13);
    assert.deepEqual(
      Object.fromEntries(
        ["app", "helper", "framework", "identity", "group"].map((role) => [
          role,
          rows.filter((row) => row.role === role).map((row) => row.operation),
        ]),
      ),
      {
        app: ["verify", "identity"],
        helper: ["verify", "identity", "entitlements"],
        framework: ["verify", "identity"],
        identity: ["verify", "identity", "entitlements"],
        group: ["verify", "identity", "entitlements"],
      },
    );
  }
  assert(
    receipt.attempts.every((row) => row.exited && row.closed && row.stdoutEnded && row.stderrEnded),
  );
  assert.equal((await f.attestor.join(91000)).joined, true);
});
