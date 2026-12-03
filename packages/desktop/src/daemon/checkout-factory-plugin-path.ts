import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

export const HOST_CHECKOUT_NAME = "Software-Factory-Core";
export const PLUGIN_CHECKOUT_NAME = "Software-Factory-Plugins";
export const PARKED_OVERLAY_BRANCH_PATTERN = /^local-dirty-overlay/;

export interface CheckoutLookup {
  exists?: (root: string) => boolean;
  currentBranch?: (root: string) => string | null;
}

export function isParkedOverlayBranch(branch: string | null): boolean {
  return branch !== null && PARKED_OVERLAY_BRANCH_PATTERN.test(branch);
}

export function hostRootFromDesktopAppPath(desktopAppPath: string): string {
  return path.resolve(desktopAppPath, "..", "..");
}

export function factoryPluginCheckoutCandidates(hostRoot: string): string[] {
  const parent = path.dirname(hostRoot);
  const hostName = path.basename(hostRoot);
  const canonical = path.join(parent, PLUGIN_CHECKOUT_NAME);
  if (!hostName.startsWith(HOST_CHECKOUT_NAME)) {
    return [canonical];
  }
  const suffix = hostName.slice(HOST_CHECKOUT_NAME.length);
  const paired = path.join(parent, `${PLUGIN_CHECKOUT_NAME}${suffix}`);
  return [...new Set([paired, canonical])];
}

export function openkalsHostCheckoutCandidates(pluginRoot: string): string[] {
  const parent = path.dirname(pluginRoot);
  const pluginName = path.basename(pluginRoot);
  const canonical = path.join(parent, HOST_CHECKOUT_NAME);
  if (!pluginName.startsWith(PLUGIN_CHECKOUT_NAME)) {
    return [canonical];
  }
  const suffix = pluginName.slice(PLUGIN_CHECKOUT_NAME.length);
  const paired = path.join(parent, `${HOST_CHECKOUT_NAME}${suffix}`);
  return [...new Set([paired, canonical])];
}

function defaultPluginExists(pluginRoot: string): boolean {
  return existsSync(path.join(pluginRoot, "openkals-plugin.json"));
}

function defaultHostExists(hostRoot: string): boolean {
  return existsSync(path.join(hostRoot, "packages", "plugin", "src"));
}

export function currentGitBranch(cwd: string): string | null {
  const result = spawnSync("git", ["-C", cwd, "rev-parse", "--abbrev-ref", "HEAD"], {
    encoding: "utf8",
  });
  if (result.error || result.status !== 0) {
    return null;
  }
  const branch = result.stdout.trim();
  return branch.length > 0 ? branch : null;
}

export function resolveFactoryPluginCheckout(
  hostRoot: string,
  env: NodeJS.ProcessEnv = process.env,
  lookup: CheckoutLookup = {},
): string {
  const fromEnv = env.OPENKALS_FACTORY_PLUGIN_SOURCE?.trim();
  if (fromEnv) {
    return fromEnv;
  }
  return firstUsableCheckout({
    candidates: factoryPluginCheckoutCandidates(hostRoot),
    exists: lookup.exists ?? defaultPluginExists,
    currentBranch: lookup.currentBranch ?? currentGitBranch,
  });
}

export function resolveOpenkalsHostCheckout(
  pluginRoot: string,
  env: NodeJS.ProcessEnv = process.env,
  lookup: CheckoutLookup = {},
): string {
  const fromEnv = env.OPENKALS_ROOT?.trim();
  if (fromEnv) {
    return fromEnv;
  }
  return firstUsableCheckout({
    candidates: openkalsHostCheckoutCandidates(pluginRoot),
    exists: lookup.exists ?? defaultHostExists,
    currentBranch: lookup.currentBranch ?? currentGitBranch,
  });
}

function firstUsableCheckout(input: {
  candidates: readonly string[];
  exists: (root: string) => boolean;
  currentBranch: (root: string) => string | null;
}): string {
  for (const candidate of input.candidates) {
    if (!input.exists(candidate)) {
      continue;
    }
    if (isParkedOverlayBranch(input.currentBranch(candidate))) {
      continue;
    }
    return candidate;
  }
  for (const candidate of input.candidates) {
    if (!isParkedOverlayBranch(input.currentBranch(candidate))) {
      return candidate;
    }
  }
  return "";
}
