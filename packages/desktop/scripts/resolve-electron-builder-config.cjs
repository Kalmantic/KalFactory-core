"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { parse } = require("yaml");
const { resolveDistribution } = require("../../../scripts/distribution.cjs");

const desktopRoot = path.resolve(__dirname, "..");

function resolveElectronBuilderConfig(environment = process.env) {
  const distribution = resolveDistribution(environment);
  const base = parse(fs.readFileSync(path.join(desktopRoot, "electron-builder.yml"), "utf8"));
  const config = structuredClone(base);

  config.productName = distribution.productName;
  config.extraMetadata = {
    ...config.extraMetadata,
    openkalsDistribution: distribution.id,
  };
  config.protocols = [
    {
      name: `${distribution.productName} agent link`,
      schemes: ["openkals"],
    },
    ...(distribution.officialOAuthProtocol
      ? [{ name: "open-Factory Google sign-in", schemes: ["openfactory"] }]
      : []),
  ];

  config.mac.artifactName = `${distribution.artifactName}-\${version}-\${arch}.\${ext}`;
  config.linux.artifactName = `${distribution.artifactName}-\${version}-\${arch}.\${ext}`;
  config.linux.vendor = distribution.productName;
  config.linux.maintainer = `${distribution.productName} <266920839+openkals-ai[bot]@users.noreply.github.com>`;
  config.appImage.artifactName = `${distribution.artifactName}-\${arch}.\${ext}`;
  config.win.artifactName = `${distribution.artifactName}-Setup-\${version}-\${arch}.\${ext}`;

  // A release build carries when it was cut, DDMMYY.HH.MM, as the macOS build
  // number (About shows "2.2.2 (081126.20.32)") and in the packaged metadata.
  // The artifact names keep the plain version: the update pipeline expects them.
  const buildStamp = environment.OPENKALS_BUILD_STAMP?.trim();
  if (buildStamp) {
    if (!/^\d{6}\.\d{2}\.\d{2}$/.test(buildStamp)) {
      throw new Error(`OPENKALS_BUILD_STAMP must be DDMMYY.HH.MM, got "${buildStamp}"`);
    }
    config.buildVersion = buildStamp;
    config.extraMetadata.openkalsBuildStamp = buildStamp;
  }

  if (!distribution.officialUpdater) {
    delete config.publish;
    delete config.mac.publish;
  }

  return config;
}

module.exports = { resolveElectronBuilderConfig };
