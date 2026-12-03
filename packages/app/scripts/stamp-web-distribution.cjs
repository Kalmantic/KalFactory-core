"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { resolveDistribution } = require("../../../scripts/distribution.cjs");

function stampWebDistribution({ distDir, environment = process.env }) {
  const distribution = resolveDistribution(environment);
  const indexPath = path.join(distDir, "index.html");
  const manifestPath = path.join(distDir, "manifest.json");
  const distributionPath = path.join(distDir, "distribution.json");
  const index = fs.readFileSync(indexPath, "utf8");
  const titlePattern =
    /(<meta\s+name=["']apple-mobile-web-app-title["']\s+content=["'])[^"']*(["']\s*\/?>)/i;
  if (!titlePattern.test(index)) {
    throw new Error("Exported index.html is missing apple-mobile-web-app-title");
  }
  const documentTitlePattern = /(<title>)[^<]*(<\/title>)/i;
  if (!documentTitlePattern.test(index)) {
    throw new Error("Exported index.html is missing a document title");
  }
  const stampedIndex = index
    .replace(titlePattern, `$1${distribution.productName}$2`)
    .replace(documentTitlePattern, `$1${distribution.productName}$2`);
  fs.writeFileSync(indexPath, stampedIndex);

  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  manifest.name = distribution.productName;
  manifest.short_name = distribution.productName;
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  const rendererMarker = {
    schemaVersion: 1,
    id: distribution.id,
    productName: distribution.productName,
    officialAccount: distribution.officialAccount,
    officialUpdater: distribution.officialUpdater,
  };
  fs.writeFileSync(distributionPath, `${JSON.stringify(rendererMarker, null, 2)}\n`);

  return {
    distribution: distribution.id,
    productName: distribution.productName,
    indexPath,
    manifestPath,
    distributionPath,
  };
}

if (require.main === module) {
  const result = stampWebDistribution({ distDir: path.resolve(__dirname, "..", "dist") });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

module.exports = { stampWebDistribution };
