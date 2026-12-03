import { homedir } from "node:os";
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

const factoryLocalRoot =
  process.env.OPENKALS_E2E_TEMP_ROOT?.trim() || path.join(homedir(), "OpenkTest", "factory-e2e");
const runningFactoryLocal =
  process.argv.includes("local-factory") ||
  process.argv.some((arg) => /software-factory-.*\.local\.spec/.test(arg));
if (runningFactoryLocal) {
  process.env.OPENKALS_E2E_TEMP_ROOT = factoryLocalRoot;
}

// E2E_METRO_PORT is set dynamically by global-setup.ts after finding a free port
// This allows multiple test runs in parallel across different worktrees
const baseURL =
  process.env.E2E_BASE_URL ?? `http://localhost:${process.env.E2E_METRO_PORT ?? "8081"}`;
const relayDeploymentSpec = "**/relay-deployment-reconnect.real.spec.ts";

export default defineConfig({
  testDir: "./e2e/browser",
  globalSetup: "./e2e/support/global-setup.ts",
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },
  // Files run concurrently, while each worker owns its daemon state. Keeping a
  // spec on one worker avoids repeating its file-level setup across daemons.
  fullyParallel: false,
  workers: Number(process.env.E2E_WORKERS ?? (process.env.CI ? "2" : "1")),
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"]],
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: process.env.E2E_RECORD_VIDEO === "1" ? "on" : "retain-on-failure",
  },
  projects: [
    {
      name: "browser",
      testIgnore: ["**/*.real.spec.ts", "**/*.local.spec.ts"],
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "local-factory",
      testMatch: ["**/software-factory-*.local.spec.ts"],
      outputDir: path.join(factoryLocalRoot, "playwright-output"),
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "real-provider",
      testMatch: ["**/*.real.spec.ts"],
      testIgnore: [relayDeploymentSpec],
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "relay-deployment",
      testMatch: [relayDeploymentSpec],
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  // Note: Metro is started by global-setup.ts on a dynamic port to allow parallel test runs
});
