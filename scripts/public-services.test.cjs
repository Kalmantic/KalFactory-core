"use strict";
const assert = require("node:assert/strict");
const { mkdtempSync, writeFileSync, rmSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { publicServiceEnvironment, firebasePublicConfiguration } = require("./public-services.cjs");
test("self-hosted configuration has no embedded service credentials", () => {
  assert.equal(firebasePublicConfiguration({}).apiKey, "");
  assert.throws(
    () => firebasePublicConfiguration({ OPENKALS_DISTRIBUTION: "official" }),
    /require Firebase configuration/,
  );
});
test("deployment configuration is supplied outside source and mapped to Expo variables", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "public-services-"));
  try {
    const file = path.join(root, "config.json");
    const firebase = {
      apiKey: "example-key",
      authDomain: "example.test",
      projectId: "example",
      storageBucket: "example.test",
      messagingSenderId: "123",
      appId: "example-app",
    };
    writeFileSync(file, JSON.stringify({ firebase }), { mode: 0o600 });
    const environment = publicServiceEnvironment({
      OPENKALS_PUBLIC_SERVICES_FILE: file,
      OPENKALS_DISTRIBUTION: "official",
    });
    assert.deepEqual(firebasePublicConfiguration(environment), firebase);
    assert.equal(environment.OPENFACTORY_POSTHOG_KEY, undefined);
    assert.throws(
      () => publicServiceEnvironment({ OPENKALS_PUBLIC_SERVICES_FILE: "relative.json" }),
      /must be absolute/,
    );
    writeFileSync(file, "malformed private data");
    assert.throws(
      () => publicServiceEnvironment({ OPENKALS_PUBLIC_SERVICES_FILE: file }),
      (error) => !error.message.includes("malformed private data"),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
