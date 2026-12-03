import { mkdtempSync, existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { compilePlugin } from "../../server/src/server/plugins/compiler.js";
import { stageBundledFactoryPluginTree } from "./bundled-factory-plugin-stage.mjs";

const temporaryDirectories = [];

function temporaryDirectory() {
  const directory = mkdtempSync(path.join(os.tmpdir(), "openkals-stage-factory-"));
  temporaryDirectories.push(directory);
  return directory;
}

function write(root, relative, contents = "runtime") {
  const target = path.join(root, relative);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, contents);
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

// Stop the same canonical compiler service used by compilePlugin; its subprocess
// lifecycle is SDK-delegated, not an independently captured native original.
afterAll(() => {
  const compilerRequire = createRequire(
    new URL("../../server/src/server/plugins/compiler.ts", import.meta.url),
  );
  return compilerRequire("esbuild").stop();
});

describe("stageBundledFactoryPluginTree", () => {
  it("compiles staged nested ESM dependencies only into the server contribution", async () => {
    const source = path.join(temporaryDirectory(), "plugin");
    const destination = path.join(temporaryDirectory(), "software-factory");
    write(source, "openkals-plugin.json", '{"id":"software-factory"}');
    write(
      source,
      "index.ts",
      `import { protocol } from "./src/rea/runner-runtime/protocol.server.mjs";
import { profile } from "./src/rea/runner-runtime/profile.server.mjs";
import { launch } from "./src/rea/runner-runtime/owned-launch.server.mjs";
export default function contribute(plugin: any) {
  plugin.handle({}, async () => [protocol(), profile(), launch()]);
  return () => undefined;
}`,
    );
    for (const [name, exported] of [
      ["protocol", "protocol"],
      ["profile", "profile"],
      ["owned-launch", "launch"],
    ])
      write(
        source,
        `src/rea/runner-runtime/${name}.server.mjs`,
        `export function ${exported}() { return "staged-esm-${name}"; }`,
      );
    stageBundledFactoryPluginTree({ sourceRoot: source, destRoot: destination });
    const { clientBundle, serverBundle } = await compilePlugin(path.join(destination, "index.ts"));
    for (const name of ["protocol", "profile", "owned-launch"]) {
      expect(serverBundle).toContain(`staged-esm-${name}`);
      expect(clientBundle).not.toContain(`staged-esm-${name}`);
    }
    expect(clientBundle).not.toContain("runner-runtime/");
  });

  it("stages only runtime code and proven pack assets from a real fixture", () => {
    const root = temporaryDirectory();
    const staged = temporaryDirectory();
    const source = path.join(root, "plugin");
    const destination = path.join(staged, "software-factory");

    write(source, "index.ts");
    write(source, "openkals-plugin.json", '{"id":"software-factory"}');
    write(source, "openkals-plugin.d.ts");
    write(source, "package.json", '{"name":"software-factory"}');
    write(source, "tsconfig.json", "{}");
    write(source, "src/factory-runtime.server.ts");
    write(source, "src/execution/python-port-shim/sitecustomize.py");
    write(source, "src/execution/python-port-shim/__pycache__/sitecustomize.pyc");
    write(source, "src/harness/provider-capabilities.yaml", "providers: []");
    write(source, "src/packs/app-maker-checker.v1/factory.yaml", "id: app");
    write(source, "src/packs/app-maker-checker.v1/skills/checker.md", "# Check");

    write(source, ".env.local", "not-a-runtime-input");
    write(source, ".npmrc", "registry=private");
    write(source, "credentials.json", "not-a-runtime-input");
    write(source, "src/secret.pem", "not-a-runtime-input");
    write(source, "src/factory-runtime.test.ts");
    write(source, "src/rea/runner-runtime/protocol.test.mjs");
    write(source, "src/credential.mjs");
    write(source, "src/secrets/hidden.mjs");
    write(source, "src/fixtures/sample.json");
    write(source, "src/test-fixtures/plugin.ts");
    write(source, "src/.QA/result.json");
    write(source, "src/Artifacts/evidence.json");
    write(source, "src/Keys/private.json");
    write(source, ".qa/result.json");
    write(source, "artifacts/evidence.json");
    write(source, "docs/private.md");
    write(source, "unrelated-root.txt");
    symlinkSync(path.join(source, ".env.local"), path.join(source, "src", "linked-env"));
    symlinkSync(path.join(source, ".env.local"), path.join(source, "src", "linked-private.mjs"));

    stageBundledFactoryPluginTree({ sourceRoot: source, destRoot: destination });

    for (const relative of [
      "index.ts",
      "openkals-plugin.json",
      "openkals-plugin.d.ts",
      "package.json",
      "tsconfig.json",
      "src/factory-runtime.server.ts",
      "src/execution/python-port-shim/sitecustomize.py",
      "src/harness/provider-capabilities.yaml",
      "src/packs/app-maker-checker.v1/factory.yaml",
      "src/packs/app-maker-checker.v1/skills/checker.md",
    ]) {
      expect(existsSync(path.join(destination, relative))).toBe(true);
    }

    for (const relative of [
      ".env.local",
      ".npmrc",
      "credentials.json",
      "src/secret.pem",
      "src/factory-runtime.test.ts",
      "src/rea/runner-runtime/protocol.test.mjs",
      "src/credential.mjs",
      "src/secrets/hidden.mjs",
      "src/linked-private.mjs",
      "src/execution/python-port-shim/__pycache__/sitecustomize.pyc",
      "src/fixtures/sample.json",
      "src/test-fixtures/plugin.ts",
      "src/.QA/result.json",
      "src/Artifacts/evidence.json",
      "src/Keys/private.json",
      "src/linked-env",
      ".qa/result.json",
      "artifacts/evidence.json",
      "docs/private.md",
      "unrelated-root.txt",
    ]) {
      expect(existsSync(path.join(destination, relative))).toBe(false);
    }
  });

  it("rejects a symlink source before touching the destination", () => {
    const root = temporaryDirectory();
    const source = path.join(root, "plugin");
    const link = path.join(root, "linked-plugin");
    const destination = path.join(root, "staged");
    write(source, "openkals-plugin.json", "{}");
    write(destination, "keep.txt");
    symlinkSync(source, link);

    expect(() =>
      stageBundledFactoryPluginTree({ sourceRoot: link, destRoot: destination }),
    ).toThrow("not a symlink");
    expect(existsSync(path.join(destination, "keep.txt"))).toBe(true);
  });
});
