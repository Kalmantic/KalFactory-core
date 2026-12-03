import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { seedBundledFactoryPlugin } from "./bundled-factory-plugin";
import {
  planBundledLinearPluginOffer,
  resolveBundledLinearPluginPath,
} from "./bundled-linear-plugin";

describe("optional bundled Linear offering", () => {
  const bundledPath = "/App/Contents/Resources/plugins/linear";

  it("offers a disabled plugin without enabling the global plugin switch", () => {
    expect(resolveBundledLinearPluginPath("/App/Contents/Resources")).toBe(bundledPath);
    expect(
      planBundledLinearPluginOffer({ bundledPath, bundledPresent: true, persisted: {} }),
    ).toEqual({
      changed: true,
      next: {
        packagedLinearOffered: true,
        plugins: { linear: { source: "directory", path: bundledPath, enabled: false } },
      },
    });
  });

  it("preserves explicit off, custom sources and all unrelated settings", () => {
    const persisted = {
      pluginsEnabled: false,
      plugins: { linear: { source: "directory" as const, path: "/my/linear", enabled: false } },
    };
    expect(planBundledLinearPluginOffer({ bundledPath, bundledPresent: true, persisted })).toEqual({
      changed: true,
      next: { ...persisted, packagedLinearOffered: true },
    });
    expect(persisted).not.toHaveProperty("packagedLinearOffered");
  });

  it("does not re-add a removed offering or move an existing bundled source", () => {
    const removed = { pluginsEnabled: true, plugins: {}, packagedLinearOffered: true };
    expect(
      planBundledLinearPluginOffer({ bundledPath, bundledPresent: true, persisted: removed }),
    ).toEqual({
      changed: false,
      next: removed,
    });
    const installed = {
      plugins: {
        linear: { source: "directory" as const, path: "/Old/App/plugins/linear", enabled: true },
      },
    };
    expect(
      planBundledLinearPluginOffer({ bundledPath, bundledPresent: true, persisted: installed }).next
        .plugins,
    ).toEqual(installed.plugins);
  });

  it("does not mark an unavailable bundle offered", () => {
    const persisted = { pluginsEnabled: false };
    const plan = planBundledLinearPluginOffer({ bundledPath, bundledPresent: false, persisted });
    expect(plan).toEqual({ changed: false, next: persisted });
    expect(plan.next).toBe(persisted);
  });

  it("persists the one-time offer after Factory defaults and honors removal on the next start", () => {
    const root = mkdtempSync(path.join(tmpdir(), "linear-offer-"));
    try {
      const resourcesPath = path.join(root, "resources");
      const openkalsHome = path.join(root, "home");
      for (const id of ["software-factory", "linear"]) {
        const directory = path.join(resourcesPath, "plugins", id);
        mkdirSync(directory, { recursive: true });
        writeFileSync(path.join(directory, "openkals-plugin.json"), JSON.stringify({ id }));
      }
      expect(seedBundledFactoryPlugin({ isPackaged: true, resourcesPath, openkalsHome })).toBe(
        true,
      );
      const configPath = path.join(openkalsHome, "config.json");
      const first = JSON.parse(readFileSync(configPath, "utf8"));
      expect(first.pluginsEnabled).toBe(true);
      expect(first.packagedLinearOffered).toBe(true);
      expect(first.plugins.linear).toEqual({
        source: "directory",
        path: path.join(resourcesPath, "plugins/linear"),
        enabled: false,
      });
      delete first.plugins.linear;
      writeFileSync(configPath, JSON.stringify(first));
      expect(seedBundledFactoryPlugin({ isPackaged: true, resourcesPath, openkalsHome })).toBe(
        false,
      );
      const after = JSON.parse(readFileSync(configPath, "utf8"));
      expect(after.plugins).toEqual(first.plugins);
      expect(after.packagedLinearOffered).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
