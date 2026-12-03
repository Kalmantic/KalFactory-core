export type PluginSourceKind = "packaged" | "local";

function normalizePluginPath(value: string): string {
  return value.trim().replace(/\\/g, "/").replace(/\/+$/, "");
}

/**
 * Packaged only when the host-reported path is one of the app's bundled plugin
 * directories. Any other configured directory is local, including a sibling checkout.
 */
export function pluginLoadedText(loadedAt: string | null | undefined): string | null {
  if (!loadedAt) return null;
  const date = new Date(loadedAt);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

export function displayedPluginSource(input: {
  path: string;
  source?: PluginSourceKind | null;
  bundledPaths?: readonly string[];
}): PluginSourceKind {
  if (input.source === "packaged" || input.source === "local") return input.source;
  return pluginSourceKind(input);
}

export function pluginSourceKind(input: {
  path: string;
  bundledPaths?: readonly string[];
}): PluginSourceKind {
  const path = normalizePluginPath(input.path);
  const bundled = (input.bundledPaths ?? []).map(normalizePluginPath).filter((item) => item);
  if (path && bundled.includes(path)) return "packaged";
  return "local";
}
