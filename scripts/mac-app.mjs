#!/usr/bin/env node
// Builds the unsigned Apple Silicon desktop app on the Mac that runs it.
// Signing and notarization stay on the release-candidate script. GitHub Actions
// does not build this pack, and it does not fetch KalFactory-plugins or
// KalFactory-inspector. Those siblings are not bundled by electron-builder.mac-easy.yml.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const desktop = path.join(root, "packages", "desktop");
const checkOnly = process.argv.includes("--check");
const shouldOpen = process.argv.includes("--open");

const steps = [
  "Install Node 22 when it is missing",
  "npm ci",
  "Build the daemon, the desktop UI, and the Electron main process",
  "Pack an unsigned arm64 .dmg and .zip with electron-builder",
  "Print the DMG path",
];

function say(message) {
  process.stdout.write(`\n==> ${message}\n`);
}

function fail(message) {
  process.stderr.write(`\nKalFactory stopped: ${message}\n`);
  process.exit(1);
}

function nodeIsNewEnough() {
  const [major, minor] = process.versions.node.split(".").map((part) => Number(part));
  return major > 22 || (major === 22 && minor >= 20);
}

function run(command, args, cwd, extraEnv = {}) {
  say(`${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: "false", ...extraEnv },
  });
  if (result.error) fail(`${command} could not start: ${result.error.message}`);
  if (result.status !== 0) fail(`${command} ${args.join(" ")} failed.`);
}

function collectPack(dir) {
  const found = { dmg: "", zip: "" };
  const walk = (current) => {
    for (const name of readdirSync(current)) {
      if (name === "github") continue;
      const full = path.join(current, name);
      if (statSync(full).isDirectory()) {
        if (!name.endsWith(".app")) walk(full);
        continue;
      }
      if (name.endsWith(".dmg") && !found.dmg) found.dmg = full;
      if (name.endsWith(".zip") && !found.zip) found.zip = full;
    }
  };
  if (existsSync(dir)) walk(dir);
  if (!found.dmg || !found.zip) {
    fail(`the pack finished without a dmg and a zip in ${dir}.`);
  }
  return found;
}

function findApp(dir) {
  const found = [];
  const walk = (current) => {
    for (const name of readdirSync(current)) {
      const full = path.join(current, name);
      if (name.endsWith(".app") && statSync(full).isDirectory()) {
        found.push(full);
        continue;
      }
      if (statSync(full).isDirectory() && !name.endsWith(".app")) walk(full);
    }
  };
  if (existsSync(dir)) walk(dir);
  return found[0] ?? null;
}

if (checkOnly) {
  process.stdout.write("Unsigned Apple Silicon pack. Full Xcode is not required.\n");
  for (const step of steps) process.stdout.write(`- ${step}\n`);
  process.stdout.write(`Config: packages/desktop/electron-builder.mac-easy.yml\n`);
  process.exit(0);
}

if (process.platform !== "darwin" || process.arch !== "arm64") {
  fail(
    `this pack is built on Apple Silicon. This machine is ${process.platform} ${process.arch}. Run ./mac-setup.sh --dmg on an Apple Silicon Mac.`,
  );
}

if (!nodeIsNewEnough()) {
  fail(`Node ${process.versions.node} is too old. mac-setup.sh installs Node 22.`);
}

say("Building the daemon");
run("npm", ["run", "build:server"], root);

say("Building the desktop UI");
run("npm", ["run", "build:app-deps"], root);
run(
  "npx",
  ["expo", "export", "--platform", "web", "--max-workers", "1", "--clear"],
  path.join(root, "packages", "app"),
  { OPENKALS_WEB_PLATFORM: "electron" },
);
run("npm", ["run", "stamp:web", "--workspace=@openkals/app"], root);

say("Building the Electron main process");
run("npm", ["run", "build:main", "--workspace=@openkals/desktop"], root);

say("Staging the Linear plugin that ships inside the repo");
run("node", ["./scripts/stage-bundled-linear-plugin.mjs"], desktop);

say("Packing the unsigned arm64 app");
run(
  "npx",
  ["electron-builder", "--config", "electron-builder.mac-easy.yml", "--mac", "--publish", "never"],
  desktop,
);

const releaseDir = path.join(desktop, "release");
const packed = collectPack(releaseDir);
const uploadDir = path.join(releaseDir, "github");
mkdirSync(uploadDir, { recursive: true });
const dmg = path.join(uploadDir, "KalFactory-R-Edition-mac-arm64.dmg");
const zip = path.join(uploadDir, "KalFactory-R-Edition-mac-arm64.zip");
copyFileSync(packed.dmg, dmg);
copyFileSync(packed.zip, zip);
const appPath = findApp(releaseDir);

process.stdout.write(
  "\nThe app is not notarized. The first time macOS blocks it, right-click KalFactory, choose Open, then Open.\n",
);
process.stdout.write(
  'Or run: xattr -dr com.apple.quarantine "/Applications/KalFactory R Edition.app"\n',
);
process.stdout.write(`\nDMG: ${dmg}\nZIP: ${zip}\n`);

if (shouldOpen) {
  if (!appPath) fail("the .app was not found in the release folder.");
  say(`Opening ${appPath}`);
  run("open", [appPath], root);
}
