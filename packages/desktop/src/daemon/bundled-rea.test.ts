import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { bundledReaEnvOverlay } from "./bundled-rea.js";
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), "rea-overlay-test-"));
  roots.push(root);
  const resourcesPath = path.join(root, "App.app/Contents/Resources");
  const nodeExecPath = path.join(
    root,
    "App.app/Contents/Frameworks/App Helper.app/Contents/MacOS/App Helper",
  );
  const cli = path.join(resourcesPath, "rea/node_modules/rea-agents/scripts/rea.mjs");
  const manifest = path.join(resourcesPath, "rea/manifest.json");
  for (const file of [cli, manifest, nodeExecPath]) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "fixture");
  }
  return { resourcesPath, nodeExecPath, platform: "darwin", arch: "arm64" };
}
it("pairs only the contained macOS Helper and both regular resources", () => {
  const input = fixture();
  expect(bundledReaEnvOverlay(input)).toEqual({
    OPENKALS_REA_BIN: path.join(input.resourcesPath, "rea/node_modules/rea-agents/scripts/rea.mjs"),
    OPENKALS_REA_NODE: input.nodeExecPath,
    OPENKALS_REA_MANIFEST: path.join(input.resourcesPath, "rea/manifest.json"),
  });
  expect(bundledReaEnvOverlay({ ...input, nodeExecPath: "/App.app/Contents/MacOS/App" })).toEqual(
    {},
  );
  expect(bundledReaEnvOverlay({ ...input, platform: "linux" })).toEqual({});
  expect(bundledReaEnvOverlay({ ...input, arch: "x64" })).toEqual({});
});
it("does not follow escaped or missing bundle files", () => {
  const input = fixture();
  const manifest = path.join(input.resourcesPath, "rea/manifest.json");
  rmSync(manifest);
  symlinkSync(input.nodeExecPath, manifest);
  expect(bundledReaEnvOverlay(input)).toEqual({});
  expect(bundledReaEnvOverlay({ ...input, resourcesPath: undefined })).toEqual({});
});
it("rejects redirected REA, framework and Helper directory roots", () => {
  for (const kind of ["rea", "frameworks", "helper"] as const) {
    const input = fixture();
    const targets = {
      rea: path.join(input.resourcesPath, "rea"),
      frameworks: path.join(input.resourcesPath, "../Frameworks"),
      helper: path.dirname(path.dirname(input.nodeExecPath)),
    };
    const target = targets[kind];
    const outside = mkdtempSync(path.join(tmpdir(), "rea-escape-test-"));
    roots.push(outside);
    const redirected = path.join(outside, "redirected");
    renameSync(target, redirected);
    symlinkSync(redirected, target);
    expect(bundledReaEnvOverlay(input)).toEqual({});
  }
});
