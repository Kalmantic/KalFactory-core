"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  assertPackagedExpoIdentity,
  assertSelfHostedBoundaryResults,
  createPackagedSmokeDaemonConfig,
  isOfficialServiceRequest,
  readPackagedDistribution,
  resolveAppAsarPath,
} = require("./packaged-distribution-network.cjs");

function packagedExpoFixture({ name = "openKals", version = "1.2.36", id = "self-hosted" } = {}) {
  const distribution = {
    id,
    productName: name,
    officialAccount: id === "official",
    officialUpdater: id === "official",
  };
  const manifest = { name, version, extra: { distribution } };
  return {
    distribution: { id, productName: id === "official" ? "open-Factory" : "openKals" },
    extractFileImpl: () => Buffer.from(JSON.stringify({ version: "1.2.36" })),
    readFileSyncImpl: (fileName) =>
      fileName.endsWith("index.html")
        ? '<script src="/_expo/static/js/web/index-fixture.js"></script>'
        : `get manifest(){return${JSON.stringify(JSON.stringify(manifest))}}`,
  };
}

test("requires the packaged Expo manifest to match desktop version and distribution", () => {
  const good = packagedExpoFixture();
  assert.deepEqual(
    assertPackagedExpoIdentity("/tmp/Software Factory.app", good.distribution, {
      platform: "darwin",
      extractFileImpl: good.extractFileImpl,
      readFileSyncImpl: good.readFileSyncImpl,
    }),
    {
      bundle: "/_expo/static/js/web/index-fixture.js",
      name: "openKals",
      version: "1.2.36",
      distribution: {
        id: "self-hosted",
        productName: "openKals",
        officialAccount: false,
        officialUpdater: false,
      },
    },
  );
  for (const bad of [
    packagedExpoFixture({ version: "1.2.32" }),
    packagedExpoFixture({ name: "open-Factory" }),
    packagedExpoFixture({ id: "official" }),
  ]) {
    assert.throws(
      () =>
        assertPackagedExpoIdentity("/tmp/Software Factory.app", good.distribution, {
          platform: "darwin",
          extractFileImpl: bad.extractFileImpl,
          readFileSyncImpl: bad.readFileSyncImpl,
        }),
      /does not match desktop package identity/,
    );
  }
  assert.throws(
    () =>
      assertPackagedExpoIdentity("/tmp/Software Factory.app", good.distribution, {
        platform: "darwin",
        extractFileImpl: good.extractFileImpl,
        readFileSyncImpl: () => "<html></html>",
      }),
    /does not reference a main Expo bundle/,
  );
  assert.throws(
    () =>
      assertPackagedExpoIdentity("/tmp/Software Factory.app", good.distribution, {
        platform: "darwin",
        extractFileImpl: good.extractFileImpl,
        readFileSyncImpl: (fileName) =>
          fileName.endsWith("index.html")
            ? '<script src="/_expo/static/js/web/index-fixture.js"></script>'
            : "const changedBundlerOutput = true;",
      }),
    /does not contain an embedded manifest/,
  );
});

test("reads packaged Expo output from the shared Linux and Windows resources layout", () => {
  const fixture = packagedExpoFixture();
  for (const platform of ["linux", "win32"]) {
    const readPaths = [];
    const result = assertPackagedExpoIdentity("/tmp/open-Factory", fixture.distribution, {
      platform,
      extractFileImpl: (asarPath) => {
        assert.equal(asarPath, "/tmp/open-Factory/resources/app.asar");
        return fixture.extractFileImpl();
      },
      readFileSyncImpl: (fileName) => {
        readPaths.push(fileName);
        return fixture.readFileSyncImpl(fileName);
      },
    });
    assert.equal(result.version, "1.2.36");
    assert.deepEqual(readPaths, [
      "/tmp/open-Factory/resources/app-dist/index.html",
      "/tmp/open-Factory/resources/app-dist/_expo/static/js/web/index-fixture.js",
    ]);
  }
});

test("reads official and self-hosted markers without changing the technical app path", () => {
  const fixture = (id) => (_asarPath, fileName) => {
    assert.equal(fileName, "package.json");
    return Buffer.from(JSON.stringify(id === undefined ? {} : { openkalsDistribution: id }));
  };

  assert.deepEqual(
    readPackagedDistribution("/tmp/Software Factory.app", {
      platform: "darwin",
      extractFileImpl: fixture("official"),
    }),
    { id: "official", productName: "open-Factory" },
  );
  assert.deepEqual(
    readPackagedDistribution("/tmp/openKals.app", {
      platform: "darwin",
      extractFileImpl: fixture("self-hosted"),
    }),
    { id: "self-hosted", productName: "openKals" },
  );
  assert.deepEqual(
    readPackagedDistribution("/tmp/legacy.app", {
      platform: "darwin",
      extractFileImpl: fixture(undefined),
    }),
    { id: "self-hosted", productName: "openKals" },
  );
  assert.equal(
    resolveAppAsarPath("/tmp/openKals.app", "darwin"),
    "/tmp/openKals.app/Contents/Resources/app.asar",
  );
});

test("fails closed for malformed packaged markers", () => {
  assert.throws(
    () =>
      readPackagedDistribution("/tmp/app", {
        platform: "linux",
        extractFileImpl: () => Buffer.from('{"openkalsDistribution":"enterprise"}'),
      }),
    /Invalid packaged distribution marker/,
  );
});

test("classifies every official account and update network boundary", () => {
  for (const url of [
    "https://factory.openfactoryai.co/",
    "https://identitytoolkit.googleapis.com/v1/accounts:lookup",
    "https://securetoken.googleapis.com/v1/token",
    "https://firestore.googleapis.com/v1/projects/jusfactory-e5112",
    "https://storage.googleapis.com/desktop-updates/latest.yml",
    "github.com:443",
    "https://objects.githubusercontent.com/release.zip",
  ]) {
    assert.equal(isOfficialServiceRequest(url), true, url);
  }
  for (const url of [
    "openkals://app/",
    "http://127.0.0.1:6768/",
    "ws://127.0.0.1:6768/ws",
    "https://example.test/product-content",
  ]) {
    assert.equal(isOfficialServiceRequest(url), false, url);
  }
});

test("accepts only local self-hosted account and update results", () => {
  const results = {
    accountSnapshot: { ok: true, snapshot: { signedIn: false } },
    googleSignIn: {
      ok: false,
      code: "unavailable",
      message: "Accounts are unavailable in self-hosted builds.",
    },
    hostClaim: { ok: true, published: false },
    updateCheck: { errorMessage: "App updates are unavailable in self-hosted builds." },
    updateInstall: {
      installed: false,
      version: "1.2.22",
      message: "App updates are unavailable in self-hosted builds.",
    },
  };
  assert.doesNotThrow(() => assertSelfHostedBoundaryResults(results));
  assert.throws(
    () =>
      assertSelfHostedBoundaryResults({
        ...results,
        googleSignIn: { ok: true, snapshot: { signedIn: true } },
      }),
    /did not fail locally/,
  );
  assert.throws(
    () =>
      assertSelfHostedBoundaryResults({
        ...results,
        googleSignIn: {
          ok: false,
          code: "unavailable",
          message: "The network request failed.",
        },
      }),
    /did not fail locally/,
  );
});

test("disables unrelated speech downloads in the packaged network-boundary profile", () => {
  assert.deepEqual(createPackagedSmokeDaemonConfig("127.0.0.1:6768"), {
    version: 1,
    daemon: {
      listen: "127.0.0.1:6768",
      relay: { enabled: false },
      mcp: { enabled: false, injectIntoAgents: false },
    },
    features: {
      dictation: { enabled: false },
      voiceMode: { enabled: false },
    },
  });
});
