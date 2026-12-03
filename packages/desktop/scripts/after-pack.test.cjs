"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

// Evaluate the actual hook with native rebuild/GUI/vendor validation boundaries
// controlled. Its filesystem copy, symlink stripping and pruning stay real.
function fixture(t, platform = "darwin") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "after-pack-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const desktop = path.join(root, "desktop");
  const appOutDir = path.join(root, "output");
  const resourcesDir =
    platform === "darwin"
      ? path.join(appOutDir, "Fixture.app/Contents/Resources")
      : path.join(appOutDir, "resources");
  const calls = [];
  const put = (relative, value = "fixture") => {
    const target = path.join(root, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, value);
    return target;
  };
  put("desktop/resources/bundled-plugins/software-factory/node_modules/yaml/index.js");
  put("desktop/resources/bundled-plugins/profiler/node_modules/coverage/index.js");
  put("desktop/resources/bundled-openwiki/node_modules/sql/index.js");
  put("desktop/resources/bundled-rea/marker.txt", "base");
  for (const relative of ["plugins/software-factory", "plugins/profiler", "openwiki"])
    fs.mkdirSync(path.join(resourcesDir, relative), { recursive: true });
  const nodePty = path.join(resourcesDir, "app.asar.unpacked/node_modules/node-pty/prebuilds");
  for (const name of [`${platform}-arm64`, "foreign-arch"]) {
    fs.mkdirSync(path.join(nodePty, name), { recursive: true });
    fs.writeFileSync(path.join(nodePty, name, "marker"), "native");
  }
  fs.symlinkSync(put("outside.txt"), path.join(resourcesDir, "openwiki/unsafe"));
  const exported = {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "after-pack.js"), "utf8"), {
    exports: exported,
    __dirname: path.join(desktop, "scripts"),
    process: { arch: "arm64", env: {} },
    console: { log() {} },
    require(name) {
      if (name === "../e2e/packaged-app-smoke.js")
        return { smokePackagedDesktopApp: async () => calls.push("smoke") };
      if (name === "./bundled-openwiki-native.cjs")
        return {
          async rebuildAndVerifyBundledOpenWiki(context) {
            assert.equal(context, input);
            assert(fs.existsSync(path.join(resourcesDir, "openwiki/node_modules/sql/index.js")));
            calls.push("rebuild");
          },
        };
      if (name === "./rea-bundle.cjs")
        return {
          copyBundle(source, destination) {
            calls.push("base-copy");
            fs.cpSync(source, destination, { recursive: true });
          },
        };
      return require(name);
    },
  });
  const input = {
    electronPlatformName: platform,
    arch: 3,
    appOutDir,
    packager: { appInfo: { productFilename: "Fixture" } },
  };
  return { api: exported, input, resourcesDir, calls, nodePty };
}

test("default hook retains base copy, plugin copies and real pruning", async (t) => {
  const f = fixture(t);
  await f.api.default(f.input);
  assert.equal(fs.readFileSync(path.join(f.resourcesDir, "rea/marker.txt"), "utf8"), "base");
  assert(
    fs.existsSync(path.join(f.resourcesDir, "plugins/software-factory/node_modules/yaml/index.js")),
  );
  assert(
    fs.existsSync(path.join(f.resourcesDir, "plugins/profiler/node_modules/coverage/index.js")),
  );
  assert(!fs.existsSync(path.join(f.resourcesDir, "openwiki/unsafe")));
  assert.deepEqual(fs.readdirSync(f.nodePty), ["darwin-arm64"]);
  assert.deepEqual(f.calls, ["base-copy", "rebuild"]);
});

test("plugin file dependencies replace staging links with packaged files", async (t) => {
  const f = fixture(t);
  const source = path.resolve(f.input.appOutDir, "../desktop/resources/bundled-plugins/profiler");
  const vendor = path.join(source, "vendor/aidascore");
  fs.mkdirSync(path.join(vendor, "dist"), { recursive: true });
  fs.writeFileSync(
    path.join(vendor, "package.json"),
    JSON.stringify({ name: "aidascore", main: "dist/index.js" }),
  );
  fs.writeFileSync(path.join(vendor, "dist/index.js"), "module.exports = 'pinned AIDA';\n");
  fs.symlinkSync("../vendor/aidascore", path.join(source, "node_modules/aidascore"));
  const packaged = path.join(f.resourcesDir, "plugins/profiler");
  fs.mkdirSync(path.join(packaged, "node_modules"), { recursive: true });
  fs.symlinkSync(vendor, path.join(packaged, "node_modules/aidascore"));

  await f.api.default(f.input);

  const dependency = path.join(packaged, "node_modules/aidascore");
  assert(fs.lstatSync(dependency).isDirectory());
  assert.equal(createRequire(path.join(packaged, "package.json"))("aidascore"), "pinned AIDA");
  assert.equal(
    fs.readFileSync(path.join(vendor, "dist/index.js"), "utf8"),
    "module.exports = 'pinned AIDA';\n",
  );
});

test("replacement stage is awaited after copies and before rebuild/pruning", async (t) => {
  const f = fixture(t);
  let release;
  const staged = new Promise((resolve) => {
    release = resolve;
  });
  const handler = f.api.createAfterPackHandler({
    stageRea({ context, resourcesDir }) {
      assert.equal(context, f.input);
      assert.equal(resourcesDir, f.resourcesDir);
      assert(
        fs.existsSync(
          path.join(resourcesDir, "plugins/software-factory/node_modules/yaml/index.js"),
        ),
      );
      f.calls.push("stage");
      return staged;
    },
  });
  let settled = false;
  const original = handler(f.input).then(() => {
    settled = true;
    return true;
  });
  await Promise.resolve();
  assert(!settled);
  assert.deepEqual(f.calls, ["stage"]);
  assert(fs.existsSync(path.join(f.nodePty, "foreign-arch")));
  release();
  await original;
  assert.deepEqual(f.calls, ["stage", "rebuild"]);
  assert.deepEqual(fs.readdirSync(f.nodePty), ["darwin-arm64"]);
});

test("stage failure prevents rebuild and later pruning", async (t) => {
  const f = fixture(t);
  const failure = new Error("stage-refused");
  const handler = f.api.createAfterPackHandler({
    async stageRea() {
      throw failure;
    },
  });
  await assert.rejects(handler(f.input), (error) => error === failure);
  assert.deepEqual(f.calls, []);
  assert(fs.existsSync(path.join(f.nodePty, "foreign-arch")));
});

test("non-mac hook skips replacement stage and preserves existing cleanup", async (t) => {
  const f = fixture(t, "linux");
  const handler = f.api.createAfterPackHandler({
    stageRea() {
      assert.fail("non-mac stage must not run");
    },
  });
  await handler(f.input);
  assert.deepEqual(f.calls, ["rebuild"]);
  assert.deepEqual(fs.readdirSync(f.nodePty), ["linux-arm64"]);
});
