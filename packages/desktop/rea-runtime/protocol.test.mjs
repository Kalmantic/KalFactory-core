import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "./test-fixture.mjs";
import {
  inventoryDigest,
  snapshotFileListDigest,
  parseManifest,
  parseDescriptor,
  parseReceipt,
} from "./protocol.mjs";
const encode = JSON.stringify;
test("strict manifest preserves exact resource/inventory digests and refuses traversal, duplicate keys and drift", () => {
  const { manifest } = fixture();
  assert.equal(
    parseManifest(encode(manifest)).inventorySha256,
    inventoryDigest(manifest.inventory),
  );
  for (const change of [
    (m) => {
      m.extra = true;
    },
    (m) => {
      m.inventory.reverse();
    },
    (m) => {
      m.inventory[0].path = "../escape";
    },
    (m) => {
      m.inventory[0].bytes++;
    },
    (m) => {
      m.native[0].signedSha256 = "a".repeat(64);
    },
    (m) => {
      m.patches.push(m.patches[0]);
    },
  ]) {
    const m = structuredClone(manifest);
    change(m);
    assert.throws(() => parseManifest(encode(m)));
  }
  assert.throws(() =>
    parseManifest(
      encode(manifest).replace('"schemaVersion":1', '"schemaVersion":1,"schemaVersion":1'),
    ),
  );
  assert.throws(() => parseManifest(Buffer.from([0xff])));
  assert.throws(() => parseManifest("\ufeff" + encode(manifest)));
});
test("descriptor has original monotonic lease, strict owner/snapshot fields and independent bounds", () => {
  const { descriptor } = fixture();
  assert.equal(parseDescriptor(encode(descriptor), 1000).endMonotonicMs, 91000);
  for (const change of [
    (d) => {
      d.command = "/bin/sh";
    },
    (d) => {
      d.endMonotonicMs++;
    },
    (d) => {
      d.workEndMonotonicMs = 81000.1;
    },
    (d) => {
      d.snapshot.files = 257;
    },
    (d) => {
      d.snapshot.totalBytes = -1;
    },
    (d) => {
      d.owner.cwd = "/tmp";
    },
  ]) {
    const d = structuredClone(descriptor);
    change(d);
    assert.throws(() => parseDescriptor(encode(d), 1000));
  }
  assert.throws(() => parseDescriptor(encode(descriptor), 81000));
  assert.throws(() => parseDescriptor(encode(descriptor), 0));
  assert.throws(() => parseDescriptor(encode(descriptor), NaN));
});
test("receipt authenticates exact bindings and requires actual joined/cleanup facts without claiming original parent closure", () => {
  const { descriptor, receipt } = fixture();
  assert.equal(parseReceipt(encode(receipt), descriptor).result, "ready");
  for (const change of [
    (r) => {
      r.nonce = descriptor.jobId;
    },
    (r) => {
      r.owner = { ...r.owner, hostId: "other" };
    },
    (r) => {
      r.resourceDigest = "0".repeat(64);
    },
    (r) => {
      r.scopeClosed = false;
    },
    (r) => {
      r.originals.drained = 0;
    },
    (r) => {
      r.failure.code = "raw-provider-secret";
    },
    (r) => {
      r.report.bytes = 65537;
    },
  ]) {
    const r = structuredClone(receipt);
    change(r);
    assert.throws(() => parseReceipt(encode(r), descriptor));
  }
  const unclean = { ...receipt, result: "cleanup_incomplete", scopeClosed: false };
  assert.equal(parseReceipt(encode(unclean), descriptor).result, "cleanup_incomplete");
  const reordered = {
    ...receipt,
    owner: { workspaceId: "workspace", installId: "install", hostId: "host" },
  };
  assert.equal(parseReceipt(encode(reordered), descriptor).result, "ready");
});

test("bounded lexical depth refuses nested input before JSON.parse and snapshot encoding is canonical", () => {
  const original = JSON.parse;
  let calls = 0;
  try {
    JSON.parse = (...args) => {
      calls++;
      return Reflect.apply(original, JSON, args);
    };
    assert.throws(() => parseManifest("[".repeat(33) + "0" + "]".repeat(33)), /json-complexity/);
    assert.equal(calls, 0);
  } finally {
    JSON.parse = original;
  }
  const rows = [{ sha256: "0".repeat(64), bytes: 1, path: "a.js" }];
  assert.equal(
    snapshotFileListDigest(rows),
    inventoryDigest([{ path: "a.js", bytes: 1, sha256: "0".repeat(64) }]),
  );
  assert.throws(() => snapshotFileListDigest([...rows, ...rows]));
  assert.throws(() =>
    snapshotFileListDigest([{ path: "a", bytes: 2097153, sha256: "0".repeat(64) }]),
  );
});

test("resource inventory admits base-scale closure independently from snapshot cap", () => {
  const { manifest } = fixture();
  const originalCount = manifest.inventory.length;
  for (let i = 0; i < 7500; i++)
    manifest.inventory.push({
      path: `base/test-${String(i).padStart(5, "0")}.js`,
      bytes: 1,
      sha256: "0".repeat(64),
    });
  manifest.inventory.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
  manifest.inventorySha256 = inventoryDigest(manifest.inventory);
  assert.equal(parseManifest(JSON.stringify(manifest)).inventory.length, 7500 + originalCount);
});

test("clean launch accounting distinguishes proven pre-spawn rejection from ambiguous acquisition", () => {
  const { descriptor, receipt } = fixture();
  const knownReject = {
    ...receipt,
    result: "cancelled",
    failure: { phase: "analysis", code: "cancelled" },
    originals: {
      attempts: 1,
      returned: 0,
      rejectedBeforeSpawn: 1,
      ambiguous: 0,
      registered: 0,
      closed: 0,
      drained: 0,
      failed: 0,
    },
  };
  assert.equal(parseReceipt(JSON.stringify(knownReject), descriptor).result, "cancelled");
  const ambiguous = {
    ...knownReject,
    originals: { ...knownReject.originals, rejectedBeforeSpawn: 0, ambiguous: 1 },
  };
  assert.throws(() => parseReceipt(JSON.stringify(ambiguous), descriptor));
  const registrationGap = {
    ...receipt,
    result: "cleanup_incomplete",
    originals: { ...receipt.originals, registered: 0, closed: 0, drained: 0 },
  };
  assert.equal(
    parseReceipt(JSON.stringify(registrationGap), descriptor).result,
    "cleanup_incomplete",
  );
  const impossible = {
    ...knownReject,
    originals: { ...knownReject.originals, rejectedBeforeSpawn: 0 },
  };
  assert.throws(() => parseReceipt(JSON.stringify(impossible), descriptor));
  assert.equal(
    parseReceipt(JSON.stringify({ ...ambiguous, result: "cleanup_incomplete" }), descriptor).result,
    "cleanup_incomplete",
  );
});

test("fixed external binding inventory namespace is accepted without widening other resource roots", () => {
  function withPath(name) {
    const { manifest } = fixture();
    manifest.inventory.push({ path: name, bytes: 1, sha256: "a".repeat(64) });
    manifest.inventory.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
    manifest.inventorySha256 = inventoryDigest(manifest.inventory);
    return manifest;
  }
  const parsed = parseManifest(encode(withPath("runtime-binding-v1/binding.mjs")));
  assert(parsed.inventory.some((row) => row.path === "runtime-binding-v1/binding.mjs"));
  for (const name of [
    "runtime-binding-v2/binding.mjs",
    "runtime-binding-v1/../escape",
    "other/binding.mjs",
    "/runtime-binding-v1/binding.mjs",
  ])
    assert.throws(() => parseManifest(encode(withPath(name))));
});
