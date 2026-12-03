import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { hashTree } from "./hash-tree.mjs";

const repoRoot = new URL("../", import.meta.url);
const scriptPath = path.join(repoRoot.pathname, "scripts/release-candidate.sh");

test("the candidate tree hash records file bytes and relative names across checkout paths", () => {
  const first = mkdtempSync(path.join(tmpdir(), "candidate-tree-first-"));
  const second = mkdtempSync(path.join(tmpdir(), "candidate-tree-second-"));
  try {
    writeFileSync(path.join(first, "index.js"), "first version\n");
    writeFileSync(path.join(second, "index.js"), "first version\n");
    const original = hashTree(first);
    assert.equal(hashTree(second), original);
    writeFileSync(path.join(first, "index.js"), "other version\n");
    assert.notEqual(hashTree(first), original);
    const changed = hashTree(first);
    renameSync(path.join(first, "index.js"), path.join(first, "other.js"));
    assert.notEqual(hashTree(first), changed);
  } finally {
    rmSync(first, { recursive: true, force: true });
    rmSync(second, { recursive: true, force: true });
  }
});

/**
 * The release script runs on the macOS system bash, which is 3.2. A construct
 * that only bash 4 understands parses fine under `bash -n` and then fails at
 * runtime, in the middle of a release. These are the ones that bite.
 */
const BASH4_ONLY = [
  { pattern: /\$\{[A-Za-z_][A-Za-z0-9_]*,,/, name: "lowercase expansion ${var,,}" },
  { pattern: /\$\{[A-Za-z_][A-Za-z0-9_]*\^\^/, name: "uppercase expansion ${var^^}" },
  { pattern: /\bmapfile\b/, name: "mapfile" },
  { pattern: /\breadarray\b/, name: "readarray" },
];

test("the release candidate script parses under the system bash", () => {
  execFileSync("bash", ["-n", scriptPath], { stdio: "pipe" });
});

test("the release candidate script avoids bash 4 only constructs", () => {
  const source = readFileSync(scriptPath, "utf8");
  const found = BASH4_ONLY.filter(({ pattern }) => pattern.test(source)).map(({ name }) => name);
  assert.deepEqual(found, []);
});

test("the release candidate script runs its help path", () => {
  const output = execFileSync("bash", [scriptPath, "--help"], { encoding: "utf8" });
  assert.match(output, /release-candidate\.sh --execute/);
  assert.match(output, /--notary-profile/);
  assert.match(output, /--aida-source/);
  assert.match(output, /--profiler-source/);
});

test("the release candidate script states the boundaries it will not cross", () => {
  const source = readFileSync(scriptPath, "utf8");
  assert.match(source, /does not publish|never does:.*publish/s);
  assert.match(source, /6767/);
  assert.match(source, /arm64 only/);
});
