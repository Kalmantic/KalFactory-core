#!/usr/bin/env npx tsx

import assert from "node:assert";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  resolveopenKalsHomePath,
  resolveopenKalsWorktreesDir,
} from "../src/commands/worktree/ls.js";

console.log("=== Worktree LS Path Helper Tests ===\n");

const originalopenKalsHome = process.env.OPENKALS_HOME;

try {
  {
    console.log("Test 1: resolves explicit OPENKALS_HOME when set");
    process.env.OPENKALS_HOME = "/tmp/openkals-explicit-home";

    assert.strictEqual(resolveopenKalsHomePath(), "/tmp/openkals-explicit-home");
    assert.strictEqual(resolveopenKalsWorktreesDir(), "/tmp/openkals-explicit-home/worktrees");
    console.log("\u2713 explicit OPENKALS_HOME is respected\n");
  }

  {
    console.log("Test 2: falls back to homedir/.openkals when OPENKALS_HOME is unset");
    delete process.env.OPENKALS_HOME;

    assert.strictEqual(resolveopenKalsHomePath(), join(homedir(), ".openkals"));
    assert.strictEqual(resolveopenKalsWorktreesDir(), join(homedir(), ".openkals", "worktrees"));
    console.log("\u2713 fallback home path is derived from os.homedir()\n");
  }
} finally {
  if (originalopenKalsHome === undefined) {
    delete process.env.OPENKALS_HOME;
  } else {
    process.env.OPENKALS_HOME = originalopenKalsHome;
  }
}

console.log("=== All worktree ls path helper tests passed ===");
