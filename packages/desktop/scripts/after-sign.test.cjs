"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createAfterSignHandler } = require("./after-sign.js");

test("signed native verification remains mandatory when GUI smoke is disabled", async () => {
  const calls = [];
  const input = { electronPlatformName: "darwin" };
  const handler = createAfterSignHandler({
    env: {},
    async verifySigned(context) {
      assert.equal(context, input);
      calls.push("native");
    },
    async smoke() {
      calls.push("gui");
    },
  });
  await handler(input);
  assert.deepEqual(calls, ["native"]);
});

test("failed signed native verification prevents optional GUI smoke", async () => {
  const calls = [];
  const handler = createAfterSignHandler({
    env: { OPENKALS_DESKTOP_SMOKE: "1" },
    async verifySigned() {
      calls.push("native");
      throw new Error("signature invalid");
    },
    async smoke() {
      calls.push("gui");
    },
  });
  await assert.rejects(handler({ electronPlatformName: "darwin" }), /signature invalid/);
  assert.deepEqual(calls, ["native"]);
});

test("optional GUI smoke follows successful native verification with the real app path", async () => {
  const calls = [];
  const handler = createAfterSignHandler({
    env: { OPENKALS_DESKTOP_SMOKE: "1" },
    async verifySigned() {
      calls.push("native");
    },
    async smoke(input) {
      calls.push(input);
    },
  });
  await handler({
    electronPlatformName: "darwin",
    appOutDir: "/tmp/example",
    packager: { appInfo: { productFilename: "Example Factory" } },
  });
  assert.deepEqual(calls, ["native", { appPath: "/tmp/example/Example Factory.app" }]);
});

test("other platforms retain their existing after-sign no-op without claiming Mac signature proof", async () => {
  const calls = [];
  const handler = createAfterSignHandler({
    env: { OPENKALS_DESKTOP_SMOKE: "1" },
    async verifySigned() {
      calls.push("native");
    },
    async smoke() {
      calls.push("gui");
    },
  });
  await handler({ electronPlatformName: "linux" });
  assert.deepEqual(calls, []);
});
