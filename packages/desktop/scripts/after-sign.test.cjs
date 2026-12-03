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

const macContext = {
  electronPlatformName: "darwin",
  appOutDir: "/tmp/example",
  packager: { appInfo: { productFilename: "Example Factory" } },
};

test("Apple submission and stapling follow the signed-app GUI gate", async () => {
  const calls = [];
  const handler = createAfterSignHandler({
    env: { OPENKALS_NOTARIZE: "1", APPLE_KEYCHAIN_PROFILE: "existing-profile" },
    async verifySigned() {
      calls.push("native");
    },
    async localSmoke(input) {
      assert.equal(input.appPath, "/tmp/example/Example Factory.app");
      calls.push("gui");
    },
    async notarize(input) {
      assert.deepEqual(input, {
        appPath: "/tmp/example/Example Factory.app",
        keychainProfile: "existing-profile",
      });
      calls.push("apple");
    },
  });
  await handler(macContext);
  assert.deepEqual(calls, ["native", "gui", "apple"]);
});

test("a failed signed-app GUI gate prevents Apple submission", async () => {
  const calls = [];
  const handler = createAfterSignHandler({
    env: { OPENKALS_NOTARIZE: "1", APPLE_KEYCHAIN_PROFILE: "existing-profile" },
    async verifySigned() {
      calls.push("native");
    },
    async localSmoke() {
      calls.push("gui");
      throw new Error("owner approval required");
    },
    async notarize() {
      calls.push("apple");
    },
  });
  await assert.rejects(handler(macContext), /owner approval required/);
  assert.deepEqual(calls, ["native", "gui"]);
});

test("local-only candidates still require the GUI gate without contacting Apple", async () => {
  const calls = [];
  const handler = createAfterSignHandler({
    env: { OPENKALS_CANDIDATE_SMOKE: "1", OPENKALS_NOTARIZE: "0" },
    async verifySigned() {
      calls.push("native");
    },
    async localSmoke() {
      calls.push("gui");
    },
    async notarize() {
      calls.push("apple");
    },
  });
  await handler(macContext);
  assert.deepEqual(calls, ["native", "gui"]);
});

test("notarization requires the existing Keychain profile", async () => {
  const handler = createAfterSignHandler({
    env: { OPENKALS_NOTARIZE: "1" },
    async verifySigned() {},
  });
  await assert.rejects(handler(macContext), /APPLE_KEYCHAIN_PROFILE/);
});
