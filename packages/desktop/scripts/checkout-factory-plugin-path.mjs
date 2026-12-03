import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

export const HOST_CHECKOUT_NAME = "Software-Factory-Core";
export const PLUGIN_CHECKOUT_NAME = "Software-Factory-Plugins";
export const PARKED_OVERLAY_BRANCH_PATTERN = /^local-dirty-overlay/;

export function isParkedOverlayBranch(branch) {
  return typeof branch === "string" && PARKED_OVERLAY_BRANCH_PATTERN.test(branch);
}

export function factoryPluginCheckoutCandidates(hostRoot) {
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

export function currentGitBranch(cwd) {
  const result = spawnSync("git", ["-C", cwd, "rev-parse", "--abbrev-ref", "HEAD"], {
    encoding: "utf8",
  });
  if (result.error || result.status !== 0) {
    return null;
  }
  const branch = result.stdout.trim();
  return branch.length > 0 ? branch : null;
}

function defaultPluginExists(pluginRoot) {
  return existsSync(path.join(pluginRoot, "openkals-plugin.json"));
}

function firstUsableCheckout(input) {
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

export function resolveFactoryPluginCheckout(hostRoot, env = process.env, lookup = {}) {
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
