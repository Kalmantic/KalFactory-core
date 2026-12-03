import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  FIREBASE_BROWSER_ORIGIN,
  FIREBASE_BROWSER_SITE,
  FIREBASE_PROJECT,
  browserHostingReleasePlan,
  verifyBrowserHostingConfig,
} from "./firebase-browser-hosting-plan.mjs";

test("plans a dedicated browser site and a narrow coordinated origin migration", () => {
  const plan = browserHostingReleasePlan();
  assert.equal(plan.mode, "dry-run");
  assert.equal(plan.firebase.project, FIREBASE_PROJECT);
  assert.equal(plan.firebase.site, FIREBASE_BROWSER_SITE);
  assert.deepEqual(plan.requiredDaemonConfig, {
    app: { baseUrl: FIREBASE_BROWSER_ORIGIN },
    daemon: { cors: { allowedOrigins: [FIREBASE_BROWSER_ORIGIN] } },
  });
});

test("hosting configuration cannot target the Firebase SSO site", async () => {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const configPath = path.resolve(scriptDir, "..", "firebase-browser-hosting.json");
  const config = await verifyBrowserHostingConfig(configPath);
  assert.equal(config.hosting.site, FIREBASE_BROWSER_SITE);
  assert.equal(config.hosting.public, "dist");
  const text = await readFile(configPath, "utf8");
  assert.equal(text.includes("openfactoryai-factory"), false);
  assert.equal(text.includes("immutable"), false);
});
