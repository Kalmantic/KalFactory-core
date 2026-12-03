#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  lstatSync,
  realpathSync,
  openSync,
  fstatSync,
  readSync,
  closeSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const defaultDesktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PINNED = "0.3.3";
const seedNames = ["package.json", "package-lock.json"];
const seedLimits = [65536, 1048576];
/** @typedef {{cwd:string,stdio:"inherit",env:NodeJS.ProcessEnv}} NpmOptions */
/** @typedef {{status:number|null,error?:Error}} NpmResult */
/** @typedef {(args:string[],options:NpmOptions)=>NpmResult} RunNpm */
/** @type {RunNpm} */
function productionNpm(args, options) {
  return spawnSync("npm", args, options);
}
/** @param {string} directory */
function canonicalDirectory(directory) {
  assert.equal(path.resolve(directory), directory, "Noncanonical OpenWiki directory");
  const stat = lstatSync(directory);
  assert(stat.isDirectory() && !stat.isSymbolicLink(), "OpenWiki directory must be ordinary");
  assert.equal(realpathSync(directory), directory, "OpenWiki directory traverses symlink");
  return { path: directory, dev: stat.dev, ino: stat.ino };
}
/** @param {string} desktopRoot */
function stagingPaths(desktopRoot) {
  const observed = [canonicalDirectory(desktopRoot)];
  for (const directory of [
    path.join(desktopRoot, "resources"),
    path.join(desktopRoot, "resources", "bundled-openwiki"),
  ]) {
    try {
      observed.push(canonicalDirectory(directory));
    } catch (error) {
      if (error && typeof error === "object" && Reflect.get(error, "code") === "ENOENT") break;
      throw error;
    }
  }
  return observed;
}
/** @param {string} file @param {number} limit */
function readBounded(file, limit) {
  const before = lstatSync(file);
  assert(before.isFile() && !before.isSymbolicLink(), "OpenWiki seed must be an ordinary file");
  assert(before.size > 0 && before.size <= limit, "OpenWiki seed exceeds byte limit");
  assert.equal(realpathSync(file), file, "OpenWiki seed traverses symlink");
  const fd = openSync(file, "r");
  let bytes;
  try {
    const opened = fstatSync(fd);
    assert.equal(opened.dev, before.dev);
    assert.equal(opened.ino, before.ino);
    const buffer = Buffer.alloc(limit + 1);
    let count = 0;
    while (count < buffer.length) {
      const read = readSync(fd, buffer, count, buffer.length - count, null);
      if (read === 0) break;
      count += read;
    }
    assert(count <= limit && count === before.size, "OpenWiki seed changed size");
    const after = fstatSync(fd);
    assert.equal(after.size, before.size);
    assert.equal(after.mtimeMs, before.mtimeMs);
    bytes = buffer.subarray(0, count);
  } finally {
    closeSync(fd);
  }
  const after = lstatSync(file);
  assert(after.isFile() && !after.isSymbolicLink(), "OpenWiki seed changed type");
  assert.equal(after.dev, before.dev);
  assert.equal(after.ino, before.ino);
  assert.equal(after.size, before.size);
  assert.equal(after.mtimeMs, before.mtimeMs);
  assert.equal(realpathSync(file), file, "OpenWiki seed path changed");
  return bytes;
}
/** @param {unknown} value */
function object(value) {
  assert(
    value !== null && typeof value === "object" && !Array.isArray(value),
    "Invalid OpenWiki seed object",
  );
  return /** @type {Record<string,unknown>} */ (value);
}
/** @param {Buffer} bytes */
function parse(bytes) {
  return object(
    JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)),
  );
}
/** @param {string} directory */
function seedBytes(directory) {
  canonicalDirectory(directory);
  return seedNames.map((name, index) => readBounded(path.join(directory, name), seedLimits[index]));
}
/** @param {Buffer[]} bytes */
function validateSeed(bytes) {
  const pkg = parse(bytes[0]),
    lock = parse(bytes[1]);
  assert.deepEqual(Object.keys(pkg).sort(), ["dependencies", "name", "private", "version"]);
  assert.equal(pkg.name, "open-factory-bundled-openwiki");
  assert.equal(pkg.private, true);
  assert.equal(pkg.version, "0.0.0");
  assert.deepEqual(pkg.dependencies, { openwiki: PINNED });
  assert.equal(lock.lockfileVersion, 3);
  assert.equal(lock.name, pkg.name);
  assert.equal(lock.version, pkg.version);
  const packages = object(lock.packages),
    root = object(packages[""]);
  assert.equal(root.name, pkg.name);
  assert.equal(root.version, pkg.version);
  assert.deepEqual(root.dependencies, pkg.dependencies);
  assert.equal(object(packages["node_modules/openwiki"]).version, PINNED);
}
/** @param {string} directory @param {Buffer[]} expected */
function unchangedSeed(directory, expected) {
  const actual = seedBytes(directory);
  for (const [index, bytes] of actual.entries())
    assert(bytes.equals(expected[index]), "Bundled OpenWiki seed bytes changed");
}
/** @param {string} cli */
function requireCli(cli) {
  const stat = lstatSync(cli);
  assert(stat.isFile() && !stat.isSymbolicLink(), "Staged OpenWiki CLI must be an ordinary file");
  assert.equal(realpathSync(cli), cli, "Staged OpenWiki CLI traverses symlink");
}
/** @param {{desktopRoot?:string,runNpm?:RunNpm}} [options] */
export function stageBundledOpenWiki({
  desktopRoot = defaultDesktopRoot,
  runNpm = productionNpm,
} = {}) {
  const destRoot = path.join(desktopRoot, "resources", "bundled-openwiki");
  const before = stagingPaths(desktopRoot);
  const seed = seedBytes(path.join(desktopRoot, "vendor", "openwiki"));
  validateSeed(seed);
  assert.deepEqual(stagingPaths(desktopRoot), before, "OpenWiki staging path changed before reset");
  rmSync(destRoot, { recursive: true, force: true });
  mkdirSync(destRoot, { recursive: true });
  const prepared = stagingPaths(desktopRoot);
  writeFileSync(path.join(destRoot, ".npmrc"), "ignore-scripts=false\n");
  for (const [index, name] of seedNames.entries())
    writeFileSync(path.join(destRoot, name), seed[index], { flag: "wx" });

  const install = runNpm(["ci", "--omit=dev", "--no-fund", "--no-audit"], {
    cwd: destRoot,
    stdio: "inherit",
    env: { ...process.env, npm_config_ignore_scripts: "" },
  });
  if (install.error || install.status !== 0) {
    throw new Error("Failed to install bundled OpenWiki CLI");
  }
  assert.deepEqual(stagingPaths(desktopRoot), prepared, "OpenWiki staging path changed during ci");
  unchangedSeed(destRoot, seed);

  const cliPath = path.join(destRoot, "node_modules", "openwiki", "dist", "cli", "cli.js");
  requireCli(cliPath);

  const sqliteAddon = path.join(
    destRoot,
    "node_modules",
    "better-sqlite3",
    "build",
    "Release",
    "better_sqlite3.node",
  );
  if (!existsSync(sqliteAddon)) {
    runNpm(["rebuild", "better-sqlite3"], {
      cwd: destRoot,
      stdio: "inherit",
      env: { ...process.env, npm_config_ignore_scripts: "" },
    });
  }
  assert.deepEqual(
    stagingPaths(desktopRoot),
    prepared,
    "OpenWiki staging path changed during rebuild",
  );
  unchangedSeed(destRoot, seed);
  requireCli(cliPath);
  if (!existsSync(sqliteAddon)) {
    console.warn(
      "OpenWiki sqlite native addon missing; Factory will write docs with the host agent.",
    );
  }

  canonicalDirectory(path.join(destRoot, "node_modules"));
  rmSync(path.join(destRoot, "node_modules", ".bin"), { recursive: true, force: true });
  console.log(`Staged OpenWiki ${PINNED} at ${destRoot}`);

  return destRoot;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  stageBundledOpenWiki();
