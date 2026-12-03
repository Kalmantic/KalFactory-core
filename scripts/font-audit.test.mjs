import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("./font-audit.mjs", import.meta.url));
function run(args) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", timeout: 15000 });
}

test("CLI documents static scope and validates options", () => {
  const result = run(["--help"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /not resolved styles/);
  for (const args of [
    ["--unknown"],
    ["--limit", "0"],
    ["--format", "csv"],
    ["--root", "bad"],
    ["--query"],
  ]) {
    assert.equal(run(args).status, 1);
  }
});

test("CLI queries a full scan; JSON ignores text limit; report writes never overwrite", async () => {
  const root = await mkdtemp(join(tmpdir(), "font-cli-test-"));
  try {
    const source =
      'export const Wiki = {fontFamily: "Arial", fontSize: 20};\nexport const Other = {fontFamily: "Georgia"};\n';
    await writeFile(join(root, "wiki.ts"), source);
    await writeFile(join(root, "other.test.ts"), 'const style = {fontFamily: "Test Face"};');
    const output = join(root, "inventory.json");
    const args = [
      "--root",
      `fixture=${root}`,
      "--format",
      "json",
      "--source-only",
      "--query",
      "Arial",
      "--limit",
      "1",
      "--out",
      output,
    ];
    const result = run(args);
    assert.equal(result.status, 0, result.stderr);
    const selected = JSON.parse(result.stdout);
    const full = JSON.parse(await readFile(output, "utf8"));
    assert.ok(selected.findings.length > 0);
    assert.ok(full.findings.length > selected.findings.length);
    assert.equal(selected.selection.totalFindings, full.findings.length);
    assert.ok(
      selected.findings.every(
        (finding) =>
          finding.context === "source" && /Arial/i.test([finding.value, finding.snippet].join(" ")),
      ),
    );
    const unlimited = run(["--root", `fixture=${root}`, "--format", "json", "--limit", "1"]);
    assert.equal(unlimited.status, 0, unlimited.stderr);
    assert.ok(JSON.parse(unlimited.stdout).findings.length > 1);
    const before = await readFile(output, "utf8");
    const retry = run(args);
    assert.equal(retry.status, 1);
    assert.match(retry.stderr, /EEXIST/);
    assert.equal(await readFile(output, "utf8"), before);
    assert.equal(await readFile(join(root, "wiki.ts"), "utf8"), source);
    assert.equal(run(["--root", `same=${root}`, "--root", `same=${root}`]).status, 1);
    const missing = run(["--root", `missing=${join(root, "missing")}`, "--format", "json"]);
    assert.equal(missing.status, 1);
    assert.ok(JSON.parse(missing.stdout).errors.length > 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
