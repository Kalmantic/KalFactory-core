"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {
  resolvePackagedMacAppPath,
  resolvePackagedResourcesDir,
} = require("./packaged-app-path.cjs");

function context(productFilename, platform = "darwin") {
  return {
    appOutDir: "/tmp/release/mac-arm64",
    electronPlatformName: platform,
    packager: { appInfo: { productFilename } },
  };
}

test("resolves official and self-hosted macOS bundles from electron-builder context", () => {
  assert.equal(
    resolvePackagedMacAppPath(context("open-Factory")),
    "/tmp/release/mac-arm64/Software Factory.app",
  );
  assert.equal(
    resolvePackagedMacAppPath(context("openKals")),
    "/tmp/release/mac-arm64/openKals.app",
  );
  assert.equal(
    resolvePackagedResourcesDir(context("openKals")),
    "/tmp/release/mac-arm64/openKals.app/Contents/Resources",
  );
});

test("keeps non-macOS resources independent of the product filename", () => {
  assert.equal(
    resolvePackagedResourcesDir(context("openKals", "linux")),
    "/tmp/release/mac-arm64/resources",
  );
});

test("fails closed when electron-builder omits the macOS product filename", () => {
  assert.throws(
    () => resolvePackagedMacAppPath(context("")),
    /electron-builder product filename must be a non-empty string/,
  );
  assert.throws(
    () =>
      resolvePackagedResourcesDir({ appOutDir: "/tmp/release", electronPlatformName: "darwin" }),
    /electron-builder product filename must be a non-empty string/,
  );
});

test("both packaging hooks use the distribution-aware path contract", () => {
  for (const filename of ["after-pack.js", "after-sign.js"]) {
    const source = fs.readFileSync(path.join(__dirname, filename), "utf8");
    assert.match(source, /packaged-app-path\.cjs/);
    assert.doesNotMatch(source, /open-Factory\.app/);
  }
});
