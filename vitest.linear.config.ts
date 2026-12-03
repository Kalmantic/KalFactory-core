import { defineConfig } from "vitest/config";

// Linear contract tests use injected ports and compile-only plugin checks, never daemon dotenv setup.
export default defineConfig({
  cacheDir: ".dev/linear-vitest-cache",
  test: {
    include: [
      "plugins/linear/**/*.test.ts",
      "packages/server/src/server/plugins/linear-bundle.test.ts",
    ],
    environment: "node",
    setupFiles: [],
    maxWorkers: 1,
    fileParallelism: false,
    testTimeout: 30000,
  },
});
