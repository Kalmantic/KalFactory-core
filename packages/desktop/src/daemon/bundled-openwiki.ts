import { existsSync } from "node:fs";
import path from "node:path";

export function resolveBundledOpenWikiCliPath(resourcesPath: string): string {
  return path.join(resourcesPath, "openwiki", "node_modules", "openwiki", "dist", "cli", "cli.js");
}

export function bundledOpenWikiEnvOverlay(
  resourcesPath: string | undefined,
  execPath: string,
): {
  OPENWIKI_BIN?: string;
  OPENWIKI_NODE?: string;
} {
  if (!resourcesPath) {
    return {};
  }
  const cliPath = resolveBundledOpenWikiCliPath(resourcesPath);
  if (!existsSync(cliPath)) {
    return {};
  }
  if (!execPath.trim()) throw new Error("Missing packaged OpenWiki runtime executable");
  return { OPENWIKI_BIN: cliPath, OPENWIKI_NODE: execPath };
}
