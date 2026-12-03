"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");
const {
  assertManagedReceipt,
  prepareManagedRuntimeProbe,
  proveManagedOpenWikiRuntime,
  runPairProbe,
} = require("./packaged-openwiki-runtime.cjs");

const runtime = {
  electron: "41.2.0",
  node: "24.14.0",
  modules: "145",
  arch: "arm64",
  platform: "darwin",
};
const expected = { bin: "/candidate/openwiki/cli.js", node: "/candidate/open-Factory", runtime };

function sqliteAdapter({ wrongRow = false, staysOpen = false } = {}) {
  const calls = [];
  class Database {
    open = true;
    constructor(filename, options) {
      calls.push(["open", filename, options]);
    }
    pragma(value) {
      calls.push(["pragma", value]);
    }
    exec(value) {
      calls.push(["exec", value]);
    }
    prepare(sql) {
      calls.push(["prepare", sql]);
      return {
        run: (...args) => calls.push(["run", ...args]),
        get: () =>
          sql.includes("sqlite_version")
            ? { version: "3.51.2" }
            : { id: 1, marker: wrongRow ? "wrong" : "fresh-managed-runtime" },
      };
    }
    close() {
      calls.push(["close"]);
      this.open = staysOpen;
    }
  }
  return { Database, calls };
}

test("pair probe validates inherited paths/runtime, closes SQLite and only then writes receipt", () => {
  const { Database, calls } = sqliteAdapter();
  const receipts = [];
  const result = runPairProbe({
    env: { OPENWIKI_BIN: expected.bin, OPENWIKI_NODE: expected.node },
    expected,
    runtime,
    loadDatabase: (bin) => {
      assert.equal(bin, expected.bin);
      return Database;
    },
    writeReceipt: (receipt) => {
      assert.deepEqual(calls.at(-1), ["close"]);
      receipts.push(receipt);
    },
  });
  assert.equal(receipts.length, 1);
  assert.deepEqual(calls[0], ["open", ":memory:", { timeout: 2000 }]);
  assertManagedReceipt(result, expected);
});

test("missing/wrong inherited pair and wrong ABI fail before dependency load or receipt", () => {
  for (const input of [
    { env: {}, runtime },
    { env: { OPENWIKI_BIN: expected.bin, OPENWIKI_NODE: "/usr/bin/node" }, runtime },
    {
      env: { OPENWIKI_BIN: expected.bin, OPENWIKI_NODE: expected.node },
      runtime: { ...runtime, modules: "127" },
    },
  ]) {
    assert.throws(() =>
      runPairProbe({
        ...input,
        expected,
        loadDatabase: () => assert.fail("Wrong pair must not load SQLite"),
        writeReceipt: () => assert.fail("Wrong pair must not produce evidence"),
      }),
    );
  }
});

test("wrong SQL or unclosed database cannot emit a successful receipt", () => {
  for (const options of [{ wrongRow: true }, { staysOpen: true }]) {
    const { Database, calls } = sqliteAdapter(options);
    assert.throws(() =>
      runPairProbe({
        env: { OPENWIKI_BIN: expected.bin, OPENWIKI_NODE: expected.node },
        expected,
        runtime,
        loadDatabase: () => Database,
        writeReceipt: () => assert.fail("Bad SQL/close cannot produce a receipt"),
      }),
    );
    assert.deepEqual(calls.at(-1), ["close"]);
  }
});

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "packaged-openwiki-contract-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const appPath = path.join(root, "Example ' Factory.app");
  const cwd = path.join(root, "owned-terminal");
  const wiki = path.join(appPath, "Contents/Resources/openwiki");
  fs.mkdirSync(wiki, { recursive: true });
  fs.mkdirSync(cwd);
  fs.writeFileSync(
    path.join(wiki, "openfactory-native-runtime.v1.json"),
    JSON.stringify({
      phase: "target_abi_pristine_electron",
      runtime,
      target: { electronVersion: runtime.electron, arch: runtime.arch },
    }),
  );
  return { root, appPath, cwd };
}

test("Mac script uses guarded inherited pair, explicit minimal env/sandbox, and no credential CLI entrypoint", (t) => {
  const f = fixture(t);
  const proof = prepareManagedRuntimeProbe({ ...f, platform: "darwin" });
  assert.ok(proof.command.includes('test "$OPENWIKI_BIN" ='));
  assert.ok(proof.command.includes('test "$OPENWIKI_NODE" ='));
  assert.ok(proof.command.includes("/usr/bin/env -i ELECTRON_RUN_AS_NODE=1"));
  assert.ok(proof.command.includes("(deny network*) (deny file-write*)"));
  assert.ok(proof.command.startsWith("unset HISTFILE; "));
  assert.ok(proof.command.includes("'\\''"));
  const script = fs.readFileSync(proof.scriptPath, "utf8");
  assert.ok(script.includes('createRequire(bin)("better-sqlite3")'));
  assert.ok(!script.includes('require("openwiki")'));
  const syntax = spawnSync(process.execPath, ["--check", proof.scriptPath], { encoding: "utf8" });
  assert.equal(syntax.status, 0, syntax.stderr);
  assert.equal(fs.existsSync(proof.receiptPath), false);
});

test("unsupported platform and old receipts fail rather than masquerading as actual native proof", (t) => {
  const f = fixture(t);
  assert.throws(() => prepareManagedRuntimeProbe({ ...f, platform: "linux" }), /macOS-only/);
  fs.writeFileSync(path.join(f.cwd, "managed-openwiki-runtime.json"), "{}");
  assert.throws(() => prepareManagedRuntimeProbe({ ...f, platform: "darwin" }), /old receipt/);
  assert.throws(() => assertManagedReceipt({ schemaVersion: 1, phase: "echo-only" }, expected));
});

test("terminal receipt reader waits for a complete actual file, not echoed command text", async (t) => {
  const f = fixture(t);
  let writer;
  t.after(() => clearTimeout(writer));
  const actualExpected = {
    bin: path.join(f.appPath, "Contents/Resources/openwiki/node_modules/openwiki/dist/cli/cli.js"),
    node: path.join(f.appPath, "Contents/MacOS/open-Factory"),
    runtime,
  };
  const receipt = {
    schemaVersion: 1,
    phase: "fresh_desktop_daemon_openwiki_runtime",
    observed: { bin: actualExpected.bin, node: actualExpected.node },
    runtime,
    sqlPassed: true,
    closed: true,
    sqliteVersion: "3.51.2",
  };
  const result = await proveManagedOpenWikiRuntime({
    ...f,
    platform: "darwin",
    artifactDir: path.join(f.root, "artifacts"),
    async sendCommand() {
      const destination = path.join(f.cwd, "managed-openwiki-runtime.json");
      fs.writeFileSync(destination, "{");
      writer = setTimeout(() => fs.writeFileSync(destination, JSON.stringify(receipt)), 10);
      return "An echo contains managed-openwiki-runtime but is not proof";
    },
  });
  assert.deepEqual(result, receipt);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(f.root, "artifacts/managed-openwiki-runtime.json"))),
    receipt,
  );
});
