import path from "node:path";
import type { PersistedConfig } from "@openkals/server";

export const BUNDLED_LINEAR_PLUGIN_ID = "linear";

export function resolveBundledLinearPluginPath(resourcesPath: string): string {
  return path.join(resourcesPath, "plugins", BUNDLED_LINEAR_PLUGIN_ID);
}

/** Offer once; Remove must survive future starts and custom installations remain user-owned. */
export function planBundledLinearPluginOffer(input: {
  bundledPath: string;
  bundledPresent: boolean;
  persisted: PersistedConfig;
}): { changed: boolean; next: PersistedConfig } {
  if (!input.bundledPresent || input.persisted.packagedLinearOffered === true) {
    return { changed: false, next: input.persisted };
  }
  const plugins = { ...input.persisted.plugins };
  if (!plugins[BUNDLED_LINEAR_PLUGIN_ID]) {
    plugins[BUNDLED_LINEAR_PLUGIN_ID] = {
      source: "directory",
      path: input.bundledPath,
      enabled: false,
    };
  }
  return {
    changed: true,
    next: { ...input.persisted, plugins, packagedLinearOffered: true },
  };
}
