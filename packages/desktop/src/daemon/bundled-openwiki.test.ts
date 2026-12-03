import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bundledOpenWikiEnvOverlay, resolveBundledOpenWikiCliPath } from "./bundled-openwiki.js";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe("bundled OpenWiki CLI", () => {
  it("resolves the CLI under extraResources/openwiki", () => {
    expect(resolveBundledOpenWikiCliPath("/App/Contents/Resources")).toBe(
      "/App/Contents/Resources/openwiki/node_modules/openwiki/dist/cli/cli.js",
    );
  });

  it("pairs the bundled CLI and packaged runtime only when the CLI exists", () => {
    expect(bundledOpenWikiEnvOverlay("/missing-resources", "/App/open-Factory")).toEqual({});
    expect(bundledOpenWikiEnvOverlay(undefined, "/App/open-Factory")).toEqual({});
    const root = mkdtempSync(join(tmpdir(), "openwiki-bundle-"));
    directories.push(root);
    const cliPath = resolveBundledOpenWikiCliPath(root);
    mkdirSync(join(cliPath, ".."), { recursive: true });
    writeFileSync(cliPath, "export {}\n");
    expect(bundledOpenWikiEnvOverlay(root, "/App/open-Factory")).toEqual({
      OPENWIKI_BIN: cliPath,
      OPENWIKI_NODE: "/App/open-Factory",
    });
  });

  it("refuses an unpaired runtime instead of falling back to PATH Node", () => {
    const root = mkdtempSync(join(tmpdir(), "openwiki-bundle-runtime-"));
    directories.push(root);
    const cliPath = resolveBundledOpenWikiCliPath(root);
    mkdirSync(join(cliPath, ".."), { recursive: true });
    writeFileSync(cliPath, "export {}\n");
    expect(() => bundledOpenWikiEnvOverlay(root, "")).toThrow("packaged OpenWiki runtime");
  });
});
