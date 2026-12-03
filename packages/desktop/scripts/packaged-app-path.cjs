"use strict";

const path = require("node:path");

function requireNonEmptyString(value, label) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value;
}

function resolvePackagedMacAppPath(context) {
  const appOutDir = requireNonEmptyString(context?.appOutDir, "after-pack appOutDir");
  const productFilename = requireNonEmptyString(
    context?.packager?.appInfo?.productFilename,
    "electron-builder product filename",
  );
  return path.join(appOutDir, `${productFilename}.app`);
}

function resolvePackagedResourcesDir(context) {
  const appOutDir = requireNonEmptyString(context?.appOutDir, "after-pack appOutDir");
  if (context?.electronPlatformName === "darwin") {
    return path.join(resolvePackagedMacAppPath(context), "Contents", "Resources");
  }
  return path.join(appOutDir, "resources");
}

module.exports = {
  resolvePackagedMacAppPath,
  resolvePackagedResourcesDir,
};
