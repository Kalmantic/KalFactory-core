import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  BUNDLED_FACTORY_PLUGIN_ID,
  BUNDLED_PROFILER_PLUGIN_ID,
  planBundledFactoryPluginSeed,
  planBundledProfilerPluginSeed,
  planPackagedFirstRunDefaults,
  planRunningDaemonFactoryPlugin,
  findFactoryPluginListItem,
  isFactoryPluginReady,
  resolveBundledFactoryPluginPath,
  resolveCheckoutFactoryPluginPath,
  seedBundledFactoryPlugin,
} from "./bundled-factory-plugin.js";

describe("bundled Factory plugin seed", () => {
  it("resolves the plugin under extraResources/plugins", () => {
    expect(resolveBundledFactoryPluginPath("/App/Contents/Resources")).toBe(
      "/App/Contents/Resources/plugins/software-factory",
    );
  });

  it("installs Factory and enables plugins on a fresh home", () => {
    const planned = planBundledFactoryPluginSeed({
      bundledPath: "/App/plugins/software-factory",
      bundledPresent: true,
      plugins: undefined,
      pluginsEnabled: undefined,
    });

    expect(planned.changed).toBe(true);
    expect(planned.pluginsEnabled).toBe(true);
    expect(planned.plugins[BUNDLED_FACTORY_PLUGIN_ID]).toEqual({
      source: "directory",
      path: "/App/plugins/software-factory",
      enabled: true,
    });
  });

  it("upserts a stale Factory path onto the bundled copy", () => {
    const planned = planBundledFactoryPluginSeed({
      bundledPath: "/App/plugins/software-factory",
      bundledPresent: true,
      plugins: {
        [BUNDLED_FACTORY_PLUGIN_ID]: {
          source: "directory",
          path: "/Users/me/Software-Factory-Plugins",
          enabled: true,
        },
      },
      pluginsEnabled: true,
    });

    expect(planned.changed).toBe(true);
    expect(planned.pluginsEnabled).toBe(true);
    expect(planned.plugins[BUNDLED_FACTORY_PLUGIN_ID]?.path).toBe("/App/plugins/software-factory");
    expect(planned.plugins[BUNDLED_FACTORY_PLUGIN_ID]?.enabled).toBe(true);
  });

  it("turns plugins on when the map only contains Factory", () => {
    const planned = planBundledFactoryPluginSeed({
      bundledPath: "/App/plugins/software-factory",
      bundledPresent: true,
      plugins: {
        [BUNDLED_FACTORY_PLUGIN_ID]: {
          source: "directory",
          path: "/App/plugins/software-factory",
          enabled: false,
        },
      },
      pluginsEnabled: false,
    });

    expect(planned.changed).toBe(true);
    expect(planned.pluginsEnabled).toBe(true);
    expect(planned.plugins[BUNDLED_FACTORY_PLUGIN_ID]?.enabled).toBe(true);
  });

  it("does not flip pluginsEnabled when other plugins already exist", () => {
    const planned = planBundledFactoryPluginSeed({
      bundledPath: "/App/plugins/software-factory",
      bundledPresent: true,
      plugins: {
        other: { source: "directory", path: "/tmp/other", enabled: true },
      },
      pluginsEnabled: false,
    });

    expect(planned.changed).toBe(true);
    expect(planned.pluginsEnabled).toBe(false);
    expect(planned.plugins[BUNDLED_FACTORY_PLUGIN_ID]?.enabled).toBe(true);
  });

  it("does nothing when the bundle is missing", () => {
    const planned = planBundledFactoryPluginSeed({
      bundledPath: "/missing",
      bundledPresent: false,
      plugins: undefined,
      pluginsEnabled: undefined,
    });

    expect(planned.changed).toBe(false);
    expect(planned.plugins).toEqual({});
  });

  it("installs Factory on a running daemon that does not have it", () => {
    expect(
      planRunningDaemonFactoryPlugin({
        bundledPath: "/App/plugins/software-factory",
        bundledPresent: true,
        running: null,
      }),
    ).toEqual({ action: "install", path: "/App/plugins/software-factory" });
  });

  it("replaces a running Factory whose path is not the bundled copy", () => {
    expect(
      planRunningDaemonFactoryPlugin({
        bundledPath: "/App/plugins/software-factory",
        bundledPresent: true,
        running: { path: "/Users/me/Software-Factory-Plugins" },
      }),
    ).toEqual({ action: "replace", path: "/App/plugins/software-factory" });
  });

  it("leaves a running Factory on the bundled path", () => {
    expect(
      planRunningDaemonFactoryPlugin({
        bundledPath: "/App/plugins/software-factory",
        bundledPresent: true,
        running: { path: "/App/plugins/software-factory" },
      }),
    ).toEqual({ action: "none" });
  });

  it("reads Factory from plugin ls JSON arrays and wrapped list payloads", () => {
    expect(
      findFactoryPluginListItem([
        { id: "software-factory", path: "/App/plugins/software-factory", enabled: true },
      ]),
    ).toEqual({
      id: BUNDLED_FACTORY_PLUGIN_ID,
      path: "/App/plugins/software-factory",
      enabled: true,
      error: null,
    });
    expect(
      isFactoryPluginReady(
        findFactoryPluginListItem({
          type: "list",
          data: [
            {
              id: "software-factory",
              path: "/App/plugins/software-factory",
              enabled: true,
              error: "failed to start",
            },
          ],
        }),
      ),
    ).toBe(false);
  });

  it("resolves the sibling checkout plugin from the desktop app path", () => {
    expect(resolveCheckoutFactoryPluginPath("/Users/me/openKals/packages/desktop")).toBe(
      "/Users/me/Software-Factory-Plugins",
    );
  });

  it("prefers OPENKALS_FACTORY_PLUGIN_SOURCE over the sibling path", () => {
    expect(
      resolveCheckoutFactoryPluginPath("/Users/me/openKals/packages/desktop", {
        OPENKALS_FACTORY_PLUGIN_SOURCE: "/opt/factory-plugin",
      }),
    ).toBe("/opt/factory-plugin");
  });

  it("seeds unpackaged desktop from the checkout plugin path", () => {
    const pluginDir = mkdtempSync(path.join(tmpdir(), "factory-plugin-"));
    const homeDir = mkdtempSync(path.join(tmpdir(), "openkals-home-"));
    writeFileSync(path.join(pluginDir, "openkals-plugin.json"), "{}\n");

    const changed = seedBundledFactoryPlugin({
      isPackaged: false,
      resourcesPath: "/unused-resources",
      openkalsHome: homeDir,
      checkoutPluginPath: pluginDir,
    });

    expect(changed).toBe(true);
    expect(JSON.parse(readFileSync(path.join(homeDir, "config.json"), "utf8"))).toMatchObject({
      pluginsEnabled: true,
      plugins: {
        [BUNDLED_FACTORY_PLUGIN_ID]: {
          source: "directory",
          path: pluginDir,
          enabled: true,
        },
      },
    });
    expect(
      JSON.parse(readFileSync(path.join(homeDir, "config.json"), "utf8")).packagedDefaultsApplied,
    ).toBeUndefined();
    rmSync(pluginDir, { recursive: true, force: true });
    rmSync(homeDir, { recursive: true, force: true });
  });

  it("does not seed unpackaged desktop when the checkout plugin is missing", () => {
    const homeDir = mkdtempSync(path.join(tmpdir(), "openkals-home-"));
    const changed = seedBundledFactoryPlugin({
      isPackaged: false,
      resourcesPath: "/unused-resources",
      openkalsHome: homeDir,
      checkoutPluginPath: path.join(tmpdir(), "missing-factory-plugin"),
    });

    expect(changed).toBe(false);
    rmSync(homeDir, { recursive: true, force: true });
  });

  it("turns on packaged first-run defaults without flipping an explicit off", () => {
    const first = planPackagedFirstRunDefaults({
      version: 1,
      pluginsEnabled: true,
    });
    expect(first.changed).toBe(true);
    expect(first.next.packagedDefaultsApplied).toBe(true);
    expect(first.next.daemon?.browserTools?.enabled).toBe(true);
    expect(first.next.daemon?.mcp?.enabled).toBe(true);
    expect(first.next.daemon?.mcp?.injectIntoAgents).toBe(true);
    expect(first.next.agents?.skills?.selection).toEqual({ mode: "all" });
    expect(first.next).not.toHaveProperty("github");

    const stamped = planPackagedFirstRunDefaults({
      ...first.next,
      daemon: {
        ...first.next.daemon,
        browserTools: { enabled: false },
        mcp: { injectIntoAgents: false },
      },
    });
    expect(stamped.changed).toBe(false);
    expect(stamped.next.daemon?.browserTools?.enabled).toBe(false);
    expect(stamped.next.daemon?.mcp?.injectIntoAgents).toBe(false);
  });

  it("seeds packaged first-run permissions onto a fresh home", () => {
    const resourcesDir = mkdtempSync(path.join(tmpdir(), "factory-resources-"));
    const pluginDir = path.join(resourcesDir, "plugins", "software-factory");
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(path.join(pluginDir, "openkals-plugin.json"), "{}\n");
    const homeDir = mkdtempSync(path.join(tmpdir(), "openkals-home-"));

    const changed = seedBundledFactoryPlugin({
      isPackaged: true,
      resourcesPath: resourcesDir,
      openkalsHome: homeDir,
    });

    const config = JSON.parse(readFileSync(path.join(homeDir, "config.json"), "utf8")) as {
      packagedDefaultsApplied?: boolean;
      pluginsEnabled?: boolean;
      plugins?: Record<string, { path?: string; enabled?: boolean }>;
      daemon?: {
        mcp?: { enabled?: boolean; injectIntoAgents?: boolean };
        browserTools?: { enabled?: boolean };
      };
      agents?: { skills?: { selection?: { mode?: string } } };
      github?: unknown;
    };
    expect(changed).toBe(true);
    expect(config.packagedDefaultsApplied).toBe(true);
    expect(config.pluginsEnabled).toBe(true);
    expect(config.plugins?.[BUNDLED_FACTORY_PLUGIN_ID]).toMatchObject({
      source: "directory",
      path: pluginDir,
      enabled: true,
    });
    expect(config.daemon?.mcp?.enabled).toBe(true);
    expect(config.daemon?.mcp?.injectIntoAgents).toBe(true);
    expect(config.daemon?.browserTools?.enabled).toBe(true);
    expect(config.agents?.skills?.selection).toEqual({ mode: "all" });
    expect(config).not.toHaveProperty("github");

    const again = seedBundledFactoryPlugin({
      isPackaged: true,
      resourcesPath: resourcesDir,
      openkalsHome: homeDir,
    });
    expect(again).toBe(false);
    const restamped = JSON.parse(readFileSync(path.join(homeDir, "config.json"), "utf8")) as {
      daemon?: { browserTools?: { enabled?: boolean } };
    };
    expect(restamped.daemon?.browserTools?.enabled).toBe(true);

    rmSync(resourcesDir, { recursive: true, force: true });
    rmSync(homeDir, { recursive: true, force: true });
  });

  it("points a packaged home at the bundled profiler plugin", () => {
    const resourcesDir = mkdtempSync(path.join(tmpdir(), "profiler-resources-"));
    const factoryDir = path.join(resourcesDir, "plugins", "software-factory");
    const profilerDir = path.join(resourcesDir, "plugins", "profiler");
    mkdirSync(factoryDir, { recursive: true });
    mkdirSync(profilerDir, { recursive: true });
    writeFileSync(path.join(factoryDir, "openkals-plugin.json"), "{}\n");
    writeFileSync(path.join(profilerDir, "openkals-plugin.json"), "{}\n");
    const homeDir = mkdtempSync(path.join(tmpdir(), "openkals-home-"));
    writeFileSync(
      path.join(homeDir, "config.json"),
      `${JSON.stringify({
        version: 1,
        packagedDefaultsApplied: true,
        pluginsEnabled: true,
        plugins: {
          [BUNDLED_FACTORY_PLUGIN_ID]: {
            source: "directory",
            path: factoryDir,
            enabled: true,
          },
        },
      })}\n`,
    );

    expect(
      seedBundledFactoryPlugin({
        isPackaged: true,
        resourcesPath: resourcesDir,
        openkalsHome: homeDir,
      }),
    ).toBe(true);
    expect(
      JSON.parse(readFileSync(path.join(homeDir, "config.json"), "utf8")).plugins,
    ).toMatchObject({
      [BUNDLED_PROFILER_PLUGIN_ID]: {
        source: "directory",
        path: profilerDir,
        enabled: true,
      },
    });
    expect(
      planBundledProfilerPluginSeed({
        bundledPath: profilerDir,
        bundledPresent: false,
        plugins: undefined,
        pluginsEnabled: true,
      }).changed,
    ).toBe(false);

    rmSync(resourcesDir, { recursive: true, force: true });
    rmSync(homeDir, { recursive: true, force: true });
  });
});
