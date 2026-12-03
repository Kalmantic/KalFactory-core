import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("macOS signing inputs", () => {
  it("uses repository-owned entitlement files for main and inherited signatures", () => {
    const config = parse(readFileSync(path.join(desktopRoot, "electron-builder.yml"), "utf8"));
    expect(config.mac.hardenedRuntime).toBe(true);
    expect(config.mac.notarize).toBe(false);
    for (const field of ["entitlements", "entitlementsInherit"]) {
      const relative = config.mac[field];
      expect(relative).toMatch(/^signing\/entitlements\.mac(?:\.inherit)?\.plist$/);
      const contents = readFileSync(path.join(desktopRoot, relative), "utf8");
      for (const key of [
        "com.apple.security.cs.allow-jit",
        "com.apple.security.cs.allow-unsigned-executable-memory",
        "com.apple.security.cs.disable-library-validation",
        "com.apple.security.device.audio-input",
      ]) {
        expect(contents).toContain(`<key>${key}</key>`);
      }
      expect(contents).not.toContain("com.apple.security.get-task-allow");
    }
  });
});
