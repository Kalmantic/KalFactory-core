import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkoutBuildWarning,
  findCheckoutRoot,
  staleCheckoutBuildMessage,
} from "./dev-build-preflight.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function fixtureRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "openkals-stale-build-"));
  roots.push(root);
  return root;
}

function touch(file: string, mtimeMs: number): void {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, "export {}\n");
  const seconds = mtimeMs / 1000;
  utimesSync(file, seconds, seconds);
}

describe("staleCheckoutBuildMessage", () => {
  it("names the owning build command when output is older", () => {
    const message = staleCheckoutBuildMessage({
      sourceNewestMs: 2_000,
      outputMtimeMs: 1_000,
      name: "Protocol",
      command: "npm run build:client",
    });
    expect(message).toContain("Development packages need rebuilding");
    expect(message).toContain("Protocol output is older than its source");
    expect(message).toContain("npm run build:client");
  });

  it("stays quiet when output is current and when source is absent", () => {
    expect(
      staleCheckoutBuildMessage({
        sourceNewestMs: 1_000,
        outputMtimeMs: 1_000,
        name: "Protocol",
        command: "npm run build:client",
      }),
    ).toBeNull();
    expect(
      staleCheckoutBuildMessage({
        sourceNewestMs: null,
        outputMtimeMs: null,
        name: "Protocol",
        command: "npm run build:client",
      }),
    ).toBeNull();
  });
});

describe("checkoutBuildWarning", () => {
  it("warns before a missing protocol build and clears after the output is newer", () => {
    const root = fixtureRoot();
    const source = join(root, "packages/protocol/src/messages.ts");
    const output = join(root, "packages/protocol/dist/messages.js");
    touch(source, 2_000);
    expect(checkoutBuildWarning(root)).toContain("npm run build:client");
    touch(output, 3_000);
    expect(checkoutBuildWarning(root)).toBeNull();
  });

  it("ignores generated files that typecheck rewrites", () => {
    const root = fixtureRoot();
    touch(join(root, "packages/protocol/src/messages.ts"), 1_000);
    touch(join(root, "packages/protocol/dist/messages.js"), 1_000);
    touch(join(root, "packages/protocol/src/generated/validation/ws-outbound.aot.ts"), 5_000);
    expect(checkoutBuildWarning(root)).toBeNull();
  });

  it("does not warn from a directory that is not a checkout", () => {
    const root = fixtureRoot();
    expect(findCheckoutRoot(join(root, "app", "dist", "index.js"))).toBeNull();
    expect(checkoutBuildWarning(root)).toBeNull();
  });
});
