"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const { extractFile } = require("@electron/asar");

const SELF_HOSTED_UPDATE_UNAVAILABLE =
  "Configure your own update feed or install a new build manually.";

const PRODUCT_BY_DISTRIBUTION = Object.freeze({
  official: "KalFactory R Edition",
  "self-hosted": "KalFactory R Edition",
});

const OFFICIAL_SERVICE_HOSTS = new Set([
  "factory.openfactoryai.co",
  "openfactoryai-pair.web.app",
  "identitytoolkit.googleapis.com",
  "securetoken.googleapis.com",
  "firestore.googleapis.com",
  "storage.googleapis.com",
  "jusfactory-e5112.firebaseapp.com",
  "jusfactory-e5112.firebasestorage.app",
  "updates.invalid",
  "api.github.com",
  "github.com",
  "github-releases.githubusercontent.com",
  "objects.githubusercontent.com",
]);

function resolveAppAsarPath(appPath, platform = process.platform) {
  if (platform === "darwin") {
    return path.join(appPath, "Contents", "Resources", "app.asar");
  }
  return path.join(appPath, "resources", "app.asar");
}

function readPackagedDistribution(
  appPath,
  { platform = process.platform, extractFileImpl = extractFile } = {},
) {
  const packageJson = JSON.parse(
    extractFileImpl(resolveAppAsarPath(appPath, platform), "package.json").toString("utf8"),
  );
  const id = packageJson.openkalsDistribution ?? "self-hosted";
  const productName = PRODUCT_BY_DISTRIBUTION[id];
  if (!productName) {
    throw new Error(`Invalid packaged distribution marker: ${JSON.stringify(id)}`);
  }
  return { id, productName };
}

function assertPackagedExpoIdentity(
  appPath,
  distribution,
  {
    platform = process.platform,
    extractFileImpl = extractFile,
    readFileSyncImpl = fs.readFileSync,
  } = {},
) {
  const packageJson = JSON.parse(
    extractFileImpl(resolveAppAsarPath(appPath, platform), "package.json").toString("utf8"),
  );
  const resources =
    platform === "darwin"
      ? path.join(appPath, "Contents", "Resources")
      : path.join(appPath, "resources");
  const appDist = path.join(resources, "app-dist");
  const html = readFileSyncImpl(path.join(appDist, "index.html"), "utf8");
  const entry = html.match(/src="(\/_expo\/static\/js\/web\/index-[^"]+\.js)"/);
  if (!entry) {
    throw new Error("Packaged HTML does not reference a main Expo bundle");
  }
  const bundle = readFileSyncImpl(path.join(appDist, entry[1].slice(1)), "utf8");
  const encodedManifest = bundle.match(/get manifest\(\)\{return("(?:\\.|[^"])*")\}/);
  if (!encodedManifest) {
    throw new Error("Packaged Expo bundle does not contain an embedded manifest");
  }
  let manifest;
  try {
    manifest = JSON.parse(JSON.parse(encodedManifest[1]));
  } catch (error) {
    throw new Error("Packaged Expo bundle manifest is malformed", { cause: error });
  }
  const expectedDistribution = {
    id: distribution.id,
    productName: distribution.productName,
    officialAccount: distribution.id === "official",
    officialUpdater: distribution.id === "official",
  };
  if (
    manifest.name !== distribution.productName ||
    manifest.version !== packageJson.version ||
    !isDeepStrictEqual(manifest.extra?.distribution, expectedDistribution)
  ) {
    throw new Error(
      `Packaged Expo manifest does not match desktop package identity: ${JSON.stringify({
        expected: {
          name: distribution.productName,
          version: packageJson.version,
          distribution: expectedDistribution,
        },
        actual: {
          name: manifest.name,
          version: manifest.version,
          distribution: manifest.extra?.distribution,
        },
      })}`,
    );
  }
  return {
    bundle: entry[1],
    name: manifest.name,
    version: manifest.version,
    distribution: manifest.extra.distribution,
  };
}

function hostnameForRequestUrl(value) {
  const requestUrl = String(value);
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(requestUrl)) {
    return requestUrl
      .split("/")[0]
      .replace(/^\[/, "")
      .replace(/\](:\d+)?$/, "")
      .replace(/:\d+$/, "")
      .toLowerCase();
  }
  try {
    return new URL(requestUrl).hostname.toLowerCase();
  } catch {
    const authority = requestUrl.replace(/^https?:\/\//, "").split("/")[0];
    return authority
      .replace(/^\[/, "")
      .replace(/\](:\d+)?$/, "")
      .replace(/:\d+$/, "")
      .toLowerCase();
  }
}

function isOfficialServiceRequest(value) {
  const hostname = hostnameForRequestUrl(value);
  return (
    OFFICIAL_SERVICE_HOSTS.has(hostname) ||
    hostname.endsWith(".openfactoryai.co") ||
    hostname.endsWith(".githubusercontent.com")
  );
}

function assertSelfHostedBoundaryResults(results) {
  if (!isDeepStrictEqual(results?.accountSnapshot, { ok: true, snapshot: { signedIn: false } })) {
    throw new Error(
      `Self-hosted account snapshot was not locally signed out: ${JSON.stringify(results)}`,
    );
  }
  if (
    results?.googleSignIn?.ok !== false ||
    results.googleSignIn.code !== "unavailable" ||
    typeof results.googleSignIn.message !== "string" ||
    !/\bself-hosted builds\b/i.test(results.googleSignIn.message)
  ) {
    throw new Error(`Self-hosted Google sign-in did not fail locally: ${JSON.stringify(results)}`);
  }
  if (!isDeepStrictEqual(results?.hostClaim, { ok: true, published: false })) {
    throw new Error(`Self-hosted host claim did not stay local: ${JSON.stringify(results)}`);
  }
  if (results?.updateCheck?.errorMessage !== SELF_HOSTED_UPDATE_UNAVAILABLE) {
    throw new Error(`Self-hosted update check did not fail locally: ${JSON.stringify(results)}`);
  }
  if (
    !isDeepStrictEqual(results?.updateInstall, {
      installed: false,
      version: results?.updateInstall?.version,
      message: SELF_HOSTED_UPDATE_UNAVAILABLE,
    })
  ) {
    throw new Error(`Self-hosted update install did not fail locally: ${JSON.stringify(results)}`);
  }
}

function createPackagedSmokeDaemonConfig(listen) {
  return {
    version: 1,
    daemon: {
      listen,
      relay: { enabled: false },
      mcp: { enabled: false, injectIntoAgents: false },
    },
    features: {
      dictation: { enabled: false },
      voiceMode: { enabled: false },
    },
  };
}

module.exports = {
  OFFICIAL_SERVICE_HOSTS,
  PRODUCT_BY_DISTRIBUTION,
  assertPackagedExpoIdentity,
  assertSelfHostedBoundaryResults,
  createPackagedSmokeDaemonConfig,
  hostnameForRequestUrl,
  isOfficialServiceRequest,
  readPackagedDistribution,
  resolveAppAsarPath,
};
