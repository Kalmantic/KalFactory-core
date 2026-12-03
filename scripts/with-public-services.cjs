"use strict";
const { spawnSync } = require("node:child_process");
const { publicServiceEnvironment, firebasePublicConfiguration } = require("./public-services.cjs");
const [separator, command, ...args] = process.argv.slice(2);
if (separator !== "--" || !command)
  throw new Error("Usage: node scripts/with-public-services.cjs -- <command> [args]");
const environment = publicServiceEnvironment();
firebasePublicConfiguration(environment);
const result = spawnSync(command, args, {
  env: environment,
  stdio: "inherit",
  shell: process.platform === "win32",
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
