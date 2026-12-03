import assert from "node:assert/strict";
/** @typedef {import('../src/daemon/rea-runtime.js').RuntimeExpectations & {schemaVersion:1,bindingVersion:'runtime-binding-v1',profileVersion:'owned-static-attestation-v2',entitlementsCanonicalization:'rea-entitlements-json-v1',attestationPolicy:'apple-anchor-ou-v1',budgetPolicy:'parent39-child39-v1',parentBootstrapPolicy:'owned-root1-plus-parent39-v1'}} BuildExpectations */
const PATCHES = Object.freeze(
  [
    "dist/application/javascript/JavaScriptApplicationService.js",
    "dist/application/javascript/JavaScriptArtifactReconstruction.js",
    "dist/artifacts/javascript/JavaScriptSourceAnalysis.js",
    "dist/javascript/analysis/JavaScriptAnalysisWorker.js",
  ].map((p) => "node_modules/rea-agents/" + p),
);
/** @param {unknown} value @param {string[]} keys @returns {Record<string,unknown>} */
function shape(value, keys) {
  assert(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.getPrototypeOf(value) === Object.prototype,
  );
  const row = /** @type {Record<string,unknown>} */ (value);
  assert(Object.keys(row).length === keys.length && keys.every((k) => Object.hasOwn(row, k)));
  return row;
}
/** @param {unknown} value */
function digest(value) {
  assert(typeof value === "string" && /^[a-f0-9]{64}$/u.test(value));
  return value;
}
/** @param {unknown} value @param {RegExp} pattern */
function match(value, pattern) {
  assert(typeof value === "string" && pattern.test(value));
  return value;
}
/** @param {unknown} value @returns {BuildExpectations} */
function validate(value) {
  const v = shape(value, [
    "schemaVersion",
    "bindingVersion",
    "profileVersion",
    "productName",
    "teamId",
    "upstream",
    "patches",
    "runnerSourceInventorySha256",
    "native",
    "entitlementsCanonicalization",
    "attestationPolicy",
    "budgetPolicy",
    "parentBootstrapPolicy",
  ]);
  assert(
    v.schemaVersion === 1 &&
      v.bindingVersion === "runtime-binding-v1" &&
      v.profileVersion === "owned-static-attestation-v2" &&
      v.entitlementsCanonicalization === "rea-entitlements-json-v1" &&
      v.attestationPolicy === "apple-anchor-ou-v1" &&
      v.budgetPolicy === "parent39-child39-v1" &&
      v.parentBootstrapPolicy === "owned-root1-plus-parent39-v1",
  );
  const u = shape(v.upstream, [
    "name",
    "version",
    "archiveSha256",
    "lockSha256",
    "baseManifestSha256",
    "baseTreeSha256",
    "overlayManifestSha256",
    "overlayTreeSha256",
  ]);
  assert(u.name === "rea-agents" && u.version === "6.5.0");
  assert(Array.isArray(v.patches) && v.patches.length === 4);
  const patches = v.patches.map((item, i) => {
    const p = shape(item, ["path", "beforeSha256", "afterSha256"]);
    assert(p.path === PATCHES[i]);
    return {
      path: PATCHES[i],
      beforeSha256: digest(p.beforeSha256),
      afterSha256: digest(p.afterSha256),
    };
  });
  assert(Array.isArray(v.native) && v.native.length === 2);
  const native = v.native.map((item, i) => {
    const n = shape(item, ["role", "sourceTreeSha256", "buildMetadataSha256"]);
    const role = /** @type {'identity'|'group'} */ (i === 0 ? "identity" : "group");
    assert(n.role === role);
    return {
      role,
      sourceTreeSha256: digest(n.sourceTreeSha256),
      buildMetadataSha256: digest(n.buildMetadataSha256),
    };
  });
  return {
    schemaVersion: 1,
    bindingVersion: "runtime-binding-v1",
    profileVersion: "owned-static-attestation-v2",
    productName: match(v.productName, /^[A-Za-z0-9][A-Za-z0-9 -]{0,79}$/u),
    teamId: match(v.teamId, /^[A-Za-z0-9]{1,64}$/u),
    upstream: {
      name: "rea-agents",
      version: "6.5.0",
      archiveSha256: digest(u.archiveSha256),
      lockSha256: digest(u.lockSha256),
      baseManifestSha256: digest(u.baseManifestSha256),
      baseTreeSha256: digest(u.baseTreeSha256),
      overlayManifestSha256: digest(u.overlayManifestSha256),
      overlayTreeSha256: digest(u.overlayTreeSha256),
    },
    patches,
    runnerSourceInventorySha256: digest(v.runnerSourceInventorySha256),
    native,
    entitlementsCanonicalization: "rea-entitlements-json-v1",
    attestationPolicy: "apple-anchor-ou-v1",
    budgetPolicy: "parent39-child39-v1",
    parentBootstrapPolicy: "owned-root1-plus-parent39-v1",
  };
}
/** @param {unknown} value */
function freeze(value) {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
}
/** Build writer and runtime reader share one closed canonical encoding. No IO.
 * @param {unknown} value */
export function encodeExpectations(value) {
  const bytes = Buffer.from(JSON.stringify(validate(value), null, 2) + "\n");
  assert(bytes.length <= 65536);
  return bytes;
}
/** Re-encoding rejects duplicates as well as noncanonical spelling/order; JSON.parse alone cannot.
 * @param {Uint8Array} input @returns {BuildExpectations} */
export function parseExpectations(input) {
  const bytes = Buffer.from(input);
  assert(bytes.length > 0 && bytes.length <= 65536);
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const value = validate(JSON.parse(text));
  assert(bytes.equals(encodeExpectations(value)));
  freeze(value);
  return value;
}
