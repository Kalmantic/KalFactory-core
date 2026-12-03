"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

/** Self-contained probe body: test adapters exercise contracts, not native SQL. */
function runPairProbe({ env, expected, runtime, loadDatabase, writeReceipt }) {
  assert.equal(env.OPENWIKI_BIN, expected.bin, "Managed daemon OpenWiki CLI pair mismatch");
  assert.equal(env.OPENWIKI_NODE, expected.node, "Managed daemon OpenWiki runtime pair mismatch");
  assert.deepEqual(runtime, expected.runtime);
  const Database = loadDatabase(env.OPENWIKI_BIN);
  let db;
  let receipt;
  try {
    db = new Database(":memory:", { timeout: 2000 });
    db.pragma("temp_store=MEMORY");
    db.exec("CREATE TABLE managed_probe(id INTEGER PRIMARY KEY, marker TEXT NOT NULL)");
    db.prepare("INSERT INTO managed_probe VALUES (?, ?)").run(1, "fresh-managed-runtime");
    assert.deepEqual(db.prepare("SELECT id,marker FROM managed_probe").get(), {
      id: 1,
      marker: "fresh-managed-runtime",
    });
    receipt = {
      schemaVersion: 1,
      phase: "fresh_desktop_daemon_openwiki_runtime",
      observed: { bin: env.OPENWIKI_BIN, node: env.OPENWIKI_NODE },
      runtime,
      sqlPassed: true,
      sqliteVersion: db.prepare("SELECT sqlite_version() AS version").get().version,
    };
  } finally {
    if (db) db.close();
  }
  assert.equal(db.open, false, "Managed runtime SQLite database did not close");
  receipt.closed = true;
  writeReceipt(receipt);
  return receipt;
}

function assertManagedReceipt(receipt, expected) {
  assert.equal(receipt.schemaVersion, 1);
  assert.equal(receipt.phase, "fresh_desktop_daemon_openwiki_runtime");
  assert.deepEqual(receipt.observed, { bin: expected.bin, node: expected.node });
  assert.deepEqual(receipt.runtime, expected.runtime);
  assert.equal(receipt.sqlPassed, true);
  assert.equal(receipt.closed, true);
  assert.match(receipt.sqliteVersion, /^\d+\.\d+\.\d+$/);
  return receipt;
}

const quote = (value) => `'${value.replace(/'/g, "'\\''")}'`;

function prepareManagedRuntimeProbe({ appPath, cwd, platform = process.platform }) {
  assert.equal(platform, "darwin", "Managed OpenWiki sandbox proof is macOS-only");
  const ownedCwd = fs.realpathSync(cwd);
  const resources = path.join(appPath, "Contents/Resources");
  const provenance = JSON.parse(
    fs.readFileSync(path.join(resources, "openwiki/openfactory-native-runtime.v1.json"), "utf8"),
  );
  assert.equal(provenance.phase, "target_abi_pristine_electron");
  const expected = {
    bin: path.join(resources, "openwiki/node_modules/openwiki/dist/cli/cli.js"),
    node: path.join(appPath, "Contents/MacOS/open-Factory"),
    runtime: provenance.runtime,
  };
  assert.equal(expected.runtime.platform, "darwin");
  assert.equal(expected.runtime.electron, provenance.target.electronVersion);
  assert.equal(expected.runtime.arch, provenance.target.arch);
  const receiptPath = path.join(ownedCwd, "managed-openwiki-runtime.json");
  const scriptPath = path.join(ownedCwd, "managed-openwiki-runtime.cjs");
  assert.equal(fs.existsSync(receiptPath), false, "Fresh proof cannot reuse an old receipt");
  const script = [
    '"use strict";',
    'const assert=require("node:assert/strict"),fs=require("node:fs"),{createRequire}=require("node:module");',
    runPairProbe.toString(),
    `runPairProbe({env:process.env,expected:${JSON.stringify(expected)},runtime:{electron:process.versions.electron,node:process.versions.node,modules:process.versions.modules,arch:process.arch,platform:process.platform},loadDatabase:bin=>createRequire(bin)("better-sqlite3"),writeReceipt:value=>fs.writeFileSync(${JSON.stringify(receiptPath)},JSON.stringify(value),{flag:"wx"})});`,
  ].join("\n");
  fs.writeFileSync(scriptPath, script, { flag: "wx" });
  const sandbox = `(version 1) (allow default) (deny network*) (deny file-write*) (allow file-write* (literal ${JSON.stringify(receiptPath)}))`;
  // These are inherited terminal variables, not host-side replacements. Check
  // them before executing anything, and never fall back to a Node from PATH.
  const command = [
    "unset HISTFILE",
    `test "$OPENWIKI_BIN" = ${quote(expected.bin)} && test "$OPENWIKI_NODE" = ${quote(expected.node)} && /usr/bin/sandbox-exec -p ${quote(sandbox)} /usr/bin/env -i ELECTRON_RUN_AS_NODE=1 "OPENWIKI_BIN=$OPENWIKI_BIN" "OPENWIKI_NODE=$OPENWIKI_NODE" ${quote(expected.node)} ${quote(scriptPath)}`,
  ].join("; ");
  return { expected, receiptPath, scriptPath, command };
}

async function proveManagedOpenWikiRuntime({
  appPath,
  cwd,
  sendCommand,
  artifactDir,
  platform = process.platform,
}) {
  const proof = prepareManagedRuntimeProbe({ appPath, cwd, platform });
  await sendCommand(proof.command);
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (fs.existsSync(proof.receiptPath)) {
      let parsed;
      try {
        parsed = JSON.parse(fs.readFileSync(proof.receiptPath, "utf8"));
      } catch (error) {
        // A receipt writer can be observed between create and its final bytes.
        // Only incomplete JSON is retried; a parsed wrong receipt fails below.
        if (!(error instanceof SyntaxError)) throw error;
      }
      if (parsed !== undefined) {
        const receipt = assertManagedReceipt(parsed, proof.expected);
        if (artifactDir) {
          const destination = path.resolve(artifactDir);
          assert.ok(!destination.startsWith(`${path.resolve(appPath)}${path.sep}`));
          assert.notEqual(destination, path.resolve(appPath));
          fs.mkdirSync(destination, { recursive: true });
          fs.writeFileSync(
            path.join(destination, "managed-openwiki-runtime.json"),
            `${JSON.stringify(receipt, null, 2)}\n`,
          );
        }
        return receipt;
      }
    }
    await delay(100);
  }
  throw new Error("Fresh desktop daemon OpenWiki runtime proof produced no SQL receipt");
}

module.exports = {
  assertManagedReceipt,
  prepareManagedRuntimeProbe,
  proveManagedOpenWikiRuntime,
  runPairProbe,
};
