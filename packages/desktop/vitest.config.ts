import { configDefaults, defineConfig } from "vitest/config";

// These suites use node:test, not vitest; CI runs them with `node --test` in the desktop job.
// Their scripts live in package.json, which the REA runtime binding pins byte for byte.
export const NODE_TEST_FILES = [
  "rea-attestation/*.test.mjs",
  "rea-runtime/*.test.mjs",
  "scripts/*.test.cjs",
  "scripts/stage-bundled-openwiki.test.mjs",
];

export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, ...NODE_TEST_FILES],
  },
});
