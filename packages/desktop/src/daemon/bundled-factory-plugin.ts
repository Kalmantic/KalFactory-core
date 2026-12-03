import { existsSync } from "node:fs";
import path from "node:path";
import { loadPersistedConfig, savePersistedConfig, type PersistedConfig } from "@openkals/server";
import {
  hostRootFromDesktopAppPath,
  resolveFactoryPluginCheckout,
  type CheckoutLookup,
} from "./checkout-factory-plugin-path.js";
import {
  planBundledLinearPluginOffer,
  resolveBundledLinearPluginPath,
} from "./bundled-linear-plugin.js";

export const BUNDLED_FACTORY_PLUGIN_ID = "software-factory";
export const BUNDLED_PROFILER_PLUGIN_ID = "profiler";

export function resolveBundledFactoryPluginPath(resourcesPath: string): string {
  return path.join(resourcesPath, "plugins", "software-factory");
}

export function resolveBundledProfilerPluginPath(resourcesPath: string): string {
  return path.join(resourcesPath, "plugins", "profiler");
}

export function resolveCheckoutFactoryPluginPath(
  desktopAppPath: string,
  env: NodeJS.ProcessEnv = process.env,
  lookup: CheckoutLookup = {},
): string {
  return resolveFactoryPluginCheckout(hostRootFromDesktopAppPath(desktopAppPath), env, lookup);
}

function pluginKeys(plugins: NonNullable<PersistedConfig["plugins"]>): string[] {
  return Object.keys(plugins);
}

function onlyFactoryPlugins(plugins: NonNullable<PersistedConfig["plugins"]>): boolean {
  const keys = pluginKeys(plugins);
  return keys.length === 0 || (keys.length === 1 && keys[0] === BUNDLED_FACTORY_PLUGIN_ID);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type RunningDaemonFactoryPluginPlan =
  | { action: "none" }
  | { action: "install"; path: string }
  | { action: "replace"; path: string };

export function planRunningDaemonFactoryPlugin(input: {
  bundledPath: string;
  bundledPresent: boolean;
  running: { path: string } | null;
}): RunningDaemonFactoryPluginPlan {
  if (!input.bundledPresent) {
    return { action: "none" };
  }
  if (!input.running) {
    return { action: "install", path: input.bundledPath };
  }
  if (input.running.path !== input.bundledPath) {
    return { action: "replace", path: input.bundledPath };
  }
  return { action: "none" };
}

export interface FactoryPluginListItem {
  id: string;
  path: string;
  enabled: boolean;
  error: string | null;
}

export function findFactoryPluginListItem(plugins: unknown): FactoryPluginListItem | null {
  let list: unknown[] = [];
  if (Array.isArray(plugins)) {
    list = plugins;
  } else if (isRecord(plugins) && Array.isArray(plugins.data)) {
    list = plugins.data;
  }
  const match = list.find((item) => isRecord(item) && item.id === BUNDLED_FACTORY_PLUGIN_ID);
  if (!match || !isRecord(match) || typeof match.path !== "string") {
    return null;
  }
  return {
    id: BUNDLED_FACTORY_PLUGIN_ID,
    path: match.path,
    enabled: match.enabled !== false,
    error: typeof match.error === "string" && match.error.length > 0 ? match.error : null,
  };
}

export function isFactoryPluginReady(plugin: FactoryPluginListItem | null): boolean {
  return plugin !== null && plugin.enabled && plugin.error === null;
}

export function planBundledFactoryPluginSeed(input: {
  bundledPath: string;
  bundledPresent: boolean;
  plugins: PersistedConfig["plugins"];
  pluginsEnabled: boolean | undefined;
}): {
  changed: boolean;
  plugins: NonNullable<PersistedConfig["plugins"]>;
  pluginsEnabled: boolean | undefined;
} {
  const plugins = { ...input.plugins };
  if (!input.bundledPresent) {
    return {
      changed: false,
      plugins,
      pluginsEnabled: input.pluginsEnabled,
    };
  }

  const current = plugins[BUNDLED_FACTORY_PLUGIN_ID];
  const needsUpsert =
    current?.source !== "directory" ||
    current.path !== input.bundledPath ||
    current.enabled !== true;
  if (needsUpsert) {
    plugins[BUNDLED_FACTORY_PLUGIN_ID] = {
      source: "directory",
      path: input.bundledPath,
      enabled: true,
    };
  }

  const pluginsEnabled = onlyFactoryPlugins(plugins) ? true : input.pluginsEnabled;
  const changed = needsUpsert || pluginsEnabled !== input.pluginsEnabled;
  return {
    changed,
    plugins,
    pluginsEnabled,
  };
}

export function planBundledProfilerPluginSeed(input: {
  bundledPath: string;
  bundledPresent: boolean;
  plugins: PersistedConfig["plugins"];
  pluginsEnabled: boolean | undefined;
}): {
  changed: boolean;
  plugins: NonNullable<PersistedConfig["plugins"]>;
  pluginsEnabled: boolean | undefined;
} {
  const plugins = { ...input.plugins };
  if (!input.bundledPresent) {
    return {
      changed: false,
      plugins,
      pluginsEnabled: input.pluginsEnabled,
    };
  }
  const current = plugins[BUNDLED_PROFILER_PLUGIN_ID];
  const needsUpsert =
    current?.source !== "directory" ||
    current.path !== input.bundledPath ||
    current.enabled !== true;
  if (needsUpsert) {
    plugins[BUNDLED_PROFILER_PLUGIN_ID] = {
      source: "directory",
      path: input.bundledPath,
      enabled: true,
    };
  }
  return {
    changed: needsUpsert,
    plugins,
    pluginsEnabled: input.pluginsEnabled,
  };
}

export function planPackagedFirstRunDefaults(persisted: PersistedConfig): {
  changed: boolean;
  next: PersistedConfig;
} {
  if (persisted.packagedDefaultsApplied === true) {
    return { changed: false, next: persisted };
  }
  const daemon = { ...persisted.daemon };
  const mcp = { ...daemon.mcp };
  if (mcp.injectIntoAgents === undefined) {
    mcp.injectIntoAgents = true;
  }
  if (mcp.enabled === undefined) {
    mcp.enabled = true;
  }
  const browserTools = { ...daemon.browserTools };
  if (browserTools.enabled === undefined) {
    browserTools.enabled = true;
  }
  const agents = { ...persisted.agents };
  const skills = { ...agents.skills };
  if (skills.selection === undefined) {
    skills.selection = { mode: "all" };
  }
  return {
    changed: true,
    next: {
      ...persisted,
      daemon: { ...daemon, mcp, browserTools },
      agents: { ...agents, skills },
      packagedDefaultsApplied: true,
    },
  };
}

export function seedBundledFactoryPlugin(input: {
  isPackaged: boolean;
  resourcesPath: string;
  openkalsHome: string;
  checkoutPluginPath?: string;
}): boolean {
  const bundledPath = input.isPackaged
    ? resolveBundledFactoryPluginPath(input.resourcesPath)
    : (input.checkoutPluginPath ?? "");
  if (!bundledPath) {
    return false;
  }

  if (!existsSync(path.join(bundledPath, "openkals-plugin.json"))) {
    return false;
  }

  const persisted = loadPersistedConfig(input.openkalsHome);
  const pluginPlan = planBundledFactoryPluginSeed({
    bundledPath,
    bundledPresent: true,
    plugins: persisted.plugins,
    pluginsEnabled: persisted.pluginsEnabled,
  });
  const profilerPath = input.isPackaged
    ? resolveBundledProfilerPluginPath(input.resourcesPath)
    : "";
  const profilerPresent =
    profilerPath.length > 0 && existsSync(path.join(profilerPath, "openkals-plugin.json"));
  const profilerPlan = planBundledProfilerPluginSeed({
    bundledPath: profilerPath,
    bundledPresent: profilerPresent,
    plugins: pluginPlan.plugins,
    pluginsEnabled: pluginPlan.pluginsEnabled,
  });
  const merged: PersistedConfig = {
    ...persisted,
    plugins: profilerPlan.plugins,
    ...(profilerPlan.pluginsEnabled !== undefined
      ? { pluginsEnabled: profilerPlan.pluginsEnabled }
      : {}),
  };
  const defaultsPlan = input.isPackaged
    ? planPackagedFirstRunDefaults(merged)
    : { changed: false, next: merged };
  const linearPath = resolveBundledLinearPluginPath(input.resourcesPath);
  const linearPlan = planBundledLinearPluginOffer({
    bundledPath: linearPath,
    bundledPresent: input.isPackaged && existsSync(path.join(linearPath, "openkals-plugin.json")),
    persisted: defaultsPlan.next,
  });
  if (
    !pluginPlan.changed &&
    !profilerPlan.changed &&
    !defaultsPlan.changed &&
    !linearPlan.changed
  ) {
    return false;
  }

  savePersistedConfig(input.openkalsHome, linearPlan.next);
  return true;
}
