"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { resolveElectronBuilderConfig } = require("./resolve-electron-builder-config.cjs");

test("self-hosted is the default resolved desktop package", () => {
  const config = resolveElectronBuilderConfig({});
  assert.equal(config.appId, "app.openfactory.desktop");
  assert.equal(config.productName, "KalFactory R Edition");
  assert.equal(config.executableName, "KalFactory");
  assert.equal(config.extraMetadata.openkalsDistribution, "self-hosted");
  assert.deepEqual(config.protocols, [
    { name: "KalFactory R Edition agent link", schemes: ["openkals"] },
  ]);
  assert.equal(config.publish, undefined);
  assert.equal(config.mac.publish, undefined);
  assert.equal(config.mac.artifactName, "KalFactory-${version}-${arch}.${ext}");
  assert.equal(config.linux.artifactName, "KalFactory-${version}-${arch}.${ext}");
  assert.equal(config.appImage.artifactName, "KalFactory-${arch}.${ext}");
  assert.equal(config.win.artifactName, "KalFactory-Setup-${version}-${arch}.${ext}");
  assert.equal(config.linux.vendor, "KalFactory R Edition");
  assert.match(config.linux.maintainer, /^KalFactory R Edition </);
});

test("official retains its marker without Firebase login or managed publishing", () => {
  const config = resolveElectronBuilderConfig({ OPENKALS_DISTRIBUTION: "official" });
  assert.equal(config.appId, "app.openfactory.desktop");
  assert.equal(config.productName, "KalFactory R Edition");
  assert.equal(config.executableName, "KalFactory");
  assert.equal(config.extraMetadata.openkalsDistribution, "official");
  assert.deepEqual(config.protocols, [
    { name: "KalFactory R Edition agent link", schemes: ["openkals"] },
  ]);
  assert.equal(config.publish, undefined);
  assert.equal(config.mac.publish, undefined);
  assert.equal(config.mac.artifactName, "KalFactory-${version}-${arch}.${ext}");
  assert.equal(config.linux.artifactName, "KalFactory-${version}-${arch}.${ext}");
  assert.equal(config.appImage.artifactName, "KalFactory-${arch}.${ext}");
  assert.equal(config.win.artifactName, "KalFactory-Setup-${version}-${arch}.${ext}");
  assert.equal(config.linux.vendor, "KalFactory R Edition");
  assert.match(config.linux.maintainer, /^KalFactory R Edition </);
});

test("bundled plugins have DMG copy headroom without retaining the temporary image size", () => {
  for (const environment of [{}, { OPENKALS_DISTRIBUTION: "official" }]) {
    const config = resolveElectronBuilderConfig(environment);
    assert.equal(config.dmg.size, "2g");
    assert.equal(config.dmg.shrink, true);
    assert.equal(config.dmg.sign, true);
    assert.equal(config.mac.notarize, false);
  }
});

test("invalid selectors abort resolved desktop packaging", () => {
  assert.throws(
    () => resolveElectronBuilderConfig({ OPENKALS_DISTRIBUTION: "enterprise" }),
    /must be exactly "official" or "self-hosted"/,
  );
});

test("a release build carries its DDMMYY.HH.MM stamp as the build number", () => {
  const config = resolveElectronBuilderConfig({
    OPENKALS_DISTRIBUTION: "official",
    OPENKALS_BUILD_STAMP: "081126.20.32",
  });
  assert.equal(config.buildVersion, "081126.20.32");
  assert.equal(config.extraMetadata.openkalsBuildStamp, "081126.20.32");
  assert.equal(config.mac.artifactName, "KalFactory-${version}-${arch}.${ext}");
  assert.equal(resolveElectronBuilderConfig({}).buildVersion, undefined);
  assert.throws(
    () => resolveElectronBuilderConfig({ OPENKALS_BUILD_STAMP: "2026-11-08" }),
    /DDMMYY\.HH\.MM/,
  );
});
