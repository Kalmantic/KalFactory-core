#!/usr/bin/env node

import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputDir =
  process.env.OPENKALS_PAINT_WATCHDOG_E2E_OUT_DIR ||
  fs.mkdtempSync(path.join(os.tmpdir(), "openkals-paint-watchdog-e2e-"));
fs.mkdirSync(outputDir, { recursive: true });
const userData = fs.mkdtempSync(path.join(outputDir, "user-data-"));
const electron =
  process.env.OPENKALS_PAINT_WATCHDOG_ELECTRON ||
  path.resolve(desktopDir, "../../node_modules/.bin/electron");
const fixture = path.join(desktopDir, "e2e/paint-watchdog-close.fixture.cjs");
const compiledModule = path.join(desktopDir, "dist/window/paint-watchdog/index.js");
const compiledModuleSha256 = crypto
  .createHash("sha256")
  .update(fs.readFileSync(compiledModule))
  .digest("hex");
const output = { stdout: "", stderr: "" };
const env = { ...process.env, OPENKALS_PAINT_WATCHDOG_USER_DATA: userData };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electron, [fixture], { env, stdio: ["ignore", "pipe", "pipe"] });
child.stdout.setEncoding("utf8").on("data", (chunk) => {
  output.stdout += chunk;
});
child.stderr.setEncoding("utf8").on("data", (chunk) => {
  output.stderr += chunk;
});

let timedOut = false;
const timeout = setTimeout(() => {
  timedOut = true;
  child.kill("SIGTERM");
}, 20_000);
const outcome = await new Promise((resolve) => {
  child.once("error", (error) => resolve({ exitCode: null, launchError: String(error) }));
  child.once("exit", (exitCode) => resolve({ exitCode, launchError: null }));
}).finally(() => clearTimeout(timeout));
const { exitCode, launchError } = outcome;
const combined = output.stdout + output.stderr;
const pass =
  !timedOut &&
  !launchError &&
  exitCode === 0 &&
  output.stdout.includes("PASS real BrowserWindow closed") &&
  !/Uncaught Exception|Object has been destroyed|FAIL uncaught|FAIL unhandled/i.test(combined);
fs.writeFileSync(path.join(outputDir, "electron.log"), combined);
fs.writeFileSync(
  path.join(outputDir, "results.json"),
  `${JSON.stringify({ pass, timedOut, exitCode, launchError, userData, electron, fixture, compiledModuleSha256 }, null, 2)}\n`,
);
console.log(`${pass ? "PASS" : "FAIL"} real Electron paint-watchdog close: ${outputDir}`);
if (!pass) {
  console.error(launchError || combined);
  process.exitCode = 1;
}
