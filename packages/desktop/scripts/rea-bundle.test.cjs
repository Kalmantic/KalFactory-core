const { test, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { createManifest, validateBundle, copyBundle, inventory } = require("./rea-bundle.cjs");
const roots = [];
const pins = new Map();
function check(root) {
  return validateBundle(root, pins.get(root));
}
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rea-bundle-test-"));
  roots.push(root);
  fs.mkdirSync(path.join(root, "node_modules/rea-agents/scripts"), { recursive: true });
  fs.copyFileSync(
    path.join(__dirname, "../vendor/rea/package-lock.json"),
    path.join(root, "package-lock.json"),
  );
  fs.writeFileSync(
    path.join(root, "node_modules/rea-agents/package.json"),
    JSON.stringify({ name: "rea-agents", version: "6.5.0", license: "MIT" }),
  );
  fs.writeFileSync(
    path.join(root, "node_modules/rea-agents/LICENSE"),
    "Synthetic license fixture\n",
  );
  fs.writeFileSync(
    path.join(root, "node_modules/rea-agents/scripts/rea.mjs"),
    "throw new Error('fixture must never execute');\n",
  );
  return root;
}
function freeze(root) {
  fs.writeFileSync(path.join(root, "manifest.json"), JSON.stringify(createManifest(root)));
  pins.set(
    root,
    createHash("sha256")
      .update(fs.readFileSync(path.join(root, "manifest.json")))
      .digest("hex"),
  );
}
test("inventory binds actual bytes, exact dependency notices and unverified capability", () => {
  const root = fixture();
  freeze(root);
  const manifest = check(root);
  assert.equal(manifest.runtimeVerified, false);
  assert.equal(manifest.version, "6.5.0");
  assert.deepEqual(manifest.dependencies[0].notices, ["node_modules/rea-agents/LICENSE"]);
  assert.equal(manifest.files.length, 4);
});
test("copy refuses existing roots and preserves every bound byte", () => {
  const root = fixture();
  freeze(root);
  const dest = path.join(root, "../", `${path.basename(root)}-copy`);
  roots.push(dest);
  copyBundle(root, dest, pins.get(root));
  assert.deepEqual(validateBundle(dest, pins.get(root)), check(root));
  assert.throws(() => copyBundle(root, dest, pins.get(root)), /already exists/u);
});
test("corrupt, additional and missing files fail without vendor imports", () => {
  const root = fixture();
  freeze(root);
  const file = path.join(root, "node_modules/rea-agents/scripts/rea.mjs");
  fs.appendFileSync(file, "changed");
  assert.throws(() => check(root), /inventory mismatch/u);
  freeze(root);
  fs.writeFileSync(path.join(root, "unknown"), "extra");
  assert.throws(() => check(root), /inventory mismatch/u);
  fs.unlinkSync(path.join(root, "unknown"));
  fs.unlinkSync(file);
  assert.throws(() => check(root), /inventory mismatch/u);
});
test("symlinks and native payloads fail; explicit acquisition exclusions are omitted", () => {
  const root = fixture();
  fs.symlinkSync("package-lock.json", path.join(root, "linked"));
  assert.throws(() => inventory(root), /symlink/u);
  fs.unlinkSync(path.join(root, "linked"));
  fs.mkdirSync(path.join(root, "node_modules/.bin"));
  fs.symlinkSync("../rea-agents/scripts/rea.mjs", path.join(root, "node_modules/.bin/rea"));
  fs.mkdirSync(path.join(root, "node_modules/rea-agents/native/windows"), { recursive: true });
  fs.writeFileSync(path.join(root, "node_modules/rea-agents/native/windows/rea.node"), "excluded");
  assert.equal(inventory(root, true).length, 4);
  assert.throws(() => inventory(root), /Excluded/u);
  fs.writeFileSync(path.join(root, "surprise.node"), "not allowed");
  assert.throws(() => inventory(root, true), /native payload/u);
});
test("changed lock and vendor identity fail closed", () => {
  const root = fixture();
  fs.writeFileSync(
    path.join(root, "node_modules/rea-agents/package.json"),
    JSON.stringify({ name: "rea-agents", version: "6.6.0" }),
  );
  assert.throws(() => createManifest(root), /version, lock/u);
});
test("regenerating a manifest cannot bless cached payload changes", () => {
  const root = fixture();
  freeze(root);
  fs.appendFileSync(path.join(root, "node_modules/rea-agents/scripts/rea.mjs"), "changed");
  fs.writeFileSync(path.join(root, "manifest.json"), JSON.stringify(createManifest(root)));
  assert.throws(() => check(root), /audited manifest pin/u);
  assert.throws(() => validateBundle(root), /audited manifest pin/u);
});
