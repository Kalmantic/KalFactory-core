import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

test("actual sealed wrappers route literal lanes and canonical dependencies", () => {
  const calls = [];
  const resolvePackagedReaRuntime = () => {};
  const describeRuntime = () => {};
  const createSignatureAttestor = () => {};
  const token = {};
  const module = { exports: {} };
  const source = readFileSync(new URL("./binding.mjs", import.meta.url), "utf8")
    .replace(/^import .*;\n/gmu, "")
    .replace(/export /gu, "");
  vm.runInNewContext(source + "\nmodule.exports={createSession,createParentSession};", {
    module,
    resolvePackagedReaRuntime,
    describeRuntime,
    createSignatureAttestor,
    createBindingSession(...args) {
      calls.push(args);
      return token;
    },
  });
  const admission = {},
    ports = {};
  for (const [name, lane] of [
    ["createSession", "child"],
    ["createParentSession", "parent"],
  ]) {
    assert.equal(module.exports[name](admission, ports), token);
    const args = calls.at(-1);
    assert.equal(args[0], admission);
    assert.equal(args[1], ports);
    assert.equal(args[2].resolvePackagedReaRuntime, resolvePackagedReaRuntime);
    assert.equal(args[2].createSignatureAttestor, createSignatureAttestor);
    assert.equal(args[3], lane);
  }
});
