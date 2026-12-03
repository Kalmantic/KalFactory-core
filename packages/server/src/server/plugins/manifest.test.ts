import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readDeclaredPluginVersion, readPluginManifest } from "./manifest.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function manifestDir(contents: string): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "openkals-plugin-manifest-"));
  roots.push(directory);
  await writeFile(path.join(directory, "openkals-plugin.json"), contents);
  return directory;
}

describe("plugin manifest version", () => {
  it("accepts a declared version and keeps an id-only manifest", async () => {
    const versioned = await manifestDir(JSON.stringify({ id: "example", version: "1.4.2" }));
    const plain = await manifestDir(JSON.stringify({ id: "example" }));

    await expect(readPluginManifest(versioned)).resolves.toEqual({
      id: "example",
      version: "1.4.2",
    });
    await expect(readPluginManifest(plain)).resolves.toEqual({ id: "example" });
  });

  it("omits a blank, non-string, or unreadable version without failing the list", async () => {
    const blank = await manifestDir(JSON.stringify({ id: "example", version: "  " }));
    const numeric = await manifestDir(JSON.stringify({ id: "example", version: 2 }));
    const broken = await manifestDir("{");

    expect(readDeclaredPluginVersion(blank)).toBeUndefined();
    expect(readDeclaredPluginVersion(numeric)).toBeUndefined();
    expect(readDeclaredPluginVersion(broken)).toBeUndefined();
    expect(readDeclaredPluginVersion(path.join(blank, "missing"))).toBeUndefined();
  });
});
