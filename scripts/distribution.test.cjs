"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {
  DISTRIBUTION_ENV,
  assertOfficialDistribution,
  resolveDistribution,
} = require("./distribution.cjs");

test("missing and blank selectors resolve to the self-hosted distribution", () => {
  for (const environment of [{}, { [DISTRIBUTION_ENV]: "" }, { [DISTRIBUTION_ENV]: "   " }]) {
    assert.deepEqual(resolveDistribution(environment), {
      id: "self-hosted",
      productName: "Software Factory",
      windowTitle: "Software Factory by Open Factory AI",
      artifactName: "Software-Factory",
      officialAccount: false,
      officialUpdater: false,
      officialOAuthProtocol: false,
    });
  }
});

test("both build profiles disable account services and OAuth callbacks", () => {
  assert.deepEqual(resolveDistribution({ [DISTRIBUTION_ENV]: "official" }), {
    id: "official",
    productName: "Software Factory",
    windowTitle: "Software Factory by Open Factory AI",
    artifactName: "Software-Factory",
    officialAccount: false,
    officialUpdater: false,
    officialOAuthProtocol: false,
  });
  assert.equal(
    assertOfficialDistribution({ [DISTRIBUTION_ENV]: "official" }, "Notarization").id,
    "official",
  );
});

test("the explicit self-hosted selector retains the source identity", () => {
  assert.equal(
    resolveDistribution({ [DISTRIBUTION_ENV]: "self-hosted" }).productName,
    "Software Factory",
  );
  assert.throws(
    () => assertOfficialDistribution({ [DISTRIBUTION_ENV]: "self-hosted" }, "Publishing"),
    /Publishing requires OPENKALS_DISTRIBUTION=official/,
  );
});

test("invalid non-empty selectors fail instead of silently choosing an identity", () => {
  for (const value of ["Official", "selfhosted", " official ", "community"]) {
    assert.throws(
      () => resolveDistribution({ [DISTRIBUTION_ENV]: value }),
      /must be exactly "official" or "self-hosted"/,
    );
  }
});

test("official release and hosted build surfaces select the official distribution", () => {
  const repoRoot = path.resolve(__dirname, "..");
  const desktopRelease = fs.readFileSync(
    path.join(repoRoot, ".github/workflows/desktop-release.yml"),
    "utf8",
  );
  const hostedApp = fs.readFileSync(
    path.join(repoRoot, ".github/workflows/deploy-app.yml"),
    "utf8",
  );
  const eas = JSON.parse(fs.readFileSync(path.join(repoRoot, "packages/app/eas.json"), "utf8"));

  assert.equal(
    desktopRelease.match(/OPENKALS_DISTRIBUTION: official/g)?.length,
    3,
    "every desktop release platform must select the official distribution",
  );
  assert.match(hostedApp, /OPENKALS_DISTRIBUTION: official/);
  assert.equal(eas.build.production.env.OPENKALS_DISTRIBUTION, "official");
});
