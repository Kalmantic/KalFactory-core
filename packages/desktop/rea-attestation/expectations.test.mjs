import test from "node:test";
import assert from "node:assert/strict";
import { encodeExpectations, parseExpectations } from "./expectations.mjs";
const hash = "a".repeat(64);
function sample() {
  return {
    schemaVersion: 1,
    bindingVersion: "runtime-binding-v1",
    profileVersion: "owned-static-attestation-v2",
    productName: "Test",
    teamId: "TEAM123",
    upstream: {
      name: "rea-agents",
      version: "6.5.0",
      archiveSha256: hash,
      lockSha256: hash,
      baseManifestSha256: hash,
      baseTreeSha256: hash,
      overlayManifestSha256: hash,
      overlayTreeSha256: hash,
    },
    patches: [
      "dist/application/javascript/JavaScriptApplicationService.js",
      "dist/application/javascript/JavaScriptArtifactReconstruction.js",
      "dist/artifacts/javascript/JavaScriptSourceAnalysis.js",
      "dist/javascript/analysis/JavaScriptAnalysisWorker.js",
    ].map((p) => ({ path: "node_modules/rea-agents/" + p, beforeSha256: hash, afterSha256: hash })),
    runnerSourceInventorySha256: hash,
    native: [
      { role: "identity", sourceTreeSha256: hash, buildMetadataSha256: hash },
      { role: "group", sourceTreeSha256: hash, buildMetadataSha256: hash },
    ],
    entitlementsCanonicalization: "rea-entitlements-json-v1",
    attestationPolicy: "apple-anchor-ou-v1",
    budgetPolicy: "parent39-child39-v1",
    parentBootstrapPolicy: "owned-root1-plus-parent39-v1",
  };
}
test("closed build expectations canonical bytes round trip and immutable independent snapshot", () => {
  const input = sample(),
    bytes = encodeExpectations(input),
    result = parseExpectations(bytes);
  assert.deepEqual(result, input);
  assert(Object.isFrozen(result.native[0]));
  input.native[0].sourceTreeSha256 = "b".repeat(64);
  assert.equal(result.native[0].sourceTreeSha256, hash);
  assert.equal(bytes.toString(), JSON.stringify(result, null, 2) + "\n");
});
test("noncanonical/duplicate/extra/malformed byte representations refuse", () => {
  const bytes = encodeExpectations(sample()),
    text = bytes.toString();
  for (const bad of [
    text.trim(),
    text + " ",
    text.replace('"schemaVersion": 1,', '"schemaVersion": 1, "schemaVersion": 1,'),
    JSON.stringify(sample()),
    "\ufeff" + text,
  ])
    assert.throws(() => parseExpectations(Buffer.from(bad)));
  assert.throws(() => parseExpectations(Buffer.from([255])));
  assert.throws(() => parseExpectations(Buffer.alloc(65537)));
});
test("all authoritative build fields and exact four paths are closed", () => {
  /** @type {((x:ReturnType<typeof sample>)=>unknown)[]} */ const changes = [
    (x) => Reflect.set(x, "extra", true),
    (x) => (x.teamId = 'TEAM"evil'),
    (x) => (x.productName = "../Test"),
    (x) => (x.upstream.version = "6.6.0"),
    (x) => Reflect.set(x.upstream, "other", hash),
    (x) => x.patches.reverse(),
    (x) => (x.patches[0].path = "../outside"),
    (x) => (x.patches[0].afterSha256 = "A".repeat(64)),
    (x) => x.native.reverse(),
    (x) => Reflect.set(x.native[0], "extra", hash),
    (x) => (x.budgetPolicy = "unbounded"),
    (x) => (x.runnerSourceInventorySha256 = hash + "0"),
  ];
  for (const change of changes) {
    const x = sample();
    change(x);
    assert.throws(() => encodeExpectations(x));
  }
});

test("parent bootstrap accounting is exact and mandatory beside unchanged inner39", () => {
  for (const value of [undefined, "parent39-child39-v1", "owned-root1-plus-parent40-v1"]) {
    const input = sample();
    input.parentBootstrapPolicy = value;
    assert.throws(() => encodeExpectations(input));
  }
  const parsed = parseExpectations(encodeExpectations(sample()));
  assert.equal(parsed.parentBootstrapPolicy, "owned-root1-plus-parent39-v1");
  assert.equal(parsed.budgetPolicy, "parent39-child39-v1");
});
