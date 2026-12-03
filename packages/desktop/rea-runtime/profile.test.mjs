import test from "node:test";
import assert from "node:assert/strict";
import * as policy from "./profile.mjs";
const roots = {
  jobRoot: "/Users/owner/jobs/one",
  runtimeRoot: "/Users/owner/apps/App.app/Contents/Resources/rea",
  frameworkRoot: "/Users/owner/apps/App.app/Contents/Frameworks",
  helper: "/Users/owner/apps/App.app/Contents/Frameworks/App Helper.app/Contents/MacOS/App Helper",
  userReadRoot: "/Users/owner",
};
test("versioned profile permits exact readonly owned app and fixed codesign while preserving denials", () => {
  assert.equal(policy.PROFILE_VERSION, "owned-static-attestation-v2");
  const text = policy.createProfile(roots);
  assert(text.includes('(subpath "/Users/owner/apps/App.app")'));
  assert(text.includes('(literal "/usr/bin/codesign")'));
  for (const literal of [
    "(deny network*)",
    '(deny file-write* (require-not (subpath "/Users/owner/jobs/one")))',
    "(deny process-exec)",
    "(deny signal (require-not (target same-sandbox)))",
    '(deny file-read-data (subpath "/Library/Keychains"))',
    "com.apple.SecurityServer",
    "com.apple.securityd",
    "com.apple.securityd.xpc",
    "com.apple.cfprefsd.agent",
    "com.apple.cfprefsd.daemon",
  ])
    assert(text.includes(literal));
});
test("derived app and write job are mutually disjoint; caller cannot widen roots/helper", () => {
  for (const jobRoot of [
    "/Users/owner",
    "/Users/owner/apps/App.app",
    "/Users/owner/apps/App.app/jobs/one",
  ])
    assert.throws(() => policy.createProfile({ ...roots, jobRoot }));
  assert.throws(() => policy.createProfile({ ...roots, frameworkRoot: "/Users/owner" }));
  assert.throws(() => policy.createProfile({ ...roots, helper: roots.frameworkRoot + "/evil" }));
  assert.throws(() =>
    policy.createProfile({
      ...roots,
      runtimeRoot: "/Users/owner/apps/App.app/Contents/Resources/not-rea",
    }),
  );
  const text = policy.createProfile({ ...roots, appRoot: "/untrusted" });
  assert(!text.includes("/untrusted"));
});
