"use strict";

const { resolveElectronBuilderConfig } = require("./scripts/resolve-electron-builder-config.cjs");

module.exports = resolveElectronBuilderConfig(process.env);
