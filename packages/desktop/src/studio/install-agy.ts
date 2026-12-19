import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import { binaryFor, loginShellPath } from "./detect.js";

export interface InstallResult {
  ok: boolean;
  message: string;
}

function prefix(): string {
  return path.join(homedir(), ".local");
}

function cacheDir(): string {
  return path.join(homedir(), "KalFactory", "npm-cache");
}

function run(command: string, args: string[], env: NodeJS.ProcessEnv): void {
  execFileSync(command, args, {
    encoding: "utf8",
    timeout: 180_000,
    env,
    stdio: "pipe",
  });
}

/**
 * Install the Antigravity CLI into a user prefix. No sudo.
 * npm is tried first. A private cache is the fallback when the default cache is not writable.
 * The official installer is the last path, and it also writes ~/.local/bin.
 */
export function installAgy(): InstallResult {
  if (binaryFor("agy")) return { ok: true, message: "Antigravity is already installed." };
  mkdirSync(prefix(), { recursive: true });
  const env = {
    ...process.env,
    PATH: `${path.join(prefix(), "bin")}${path.delimiter}${loginShellPath()}`,
    npm_config_prefix: prefix(),
  };
  const packages = ["@google/antigravity-cli", "antigravity-cli"];
  let last = "npm could not install Antigravity.";
  for (const name of packages) {
    try {
      run("npm", ["install", "-g", name], env);
      if (binaryFor("agy") || existsSync(path.join(prefix(), "bin", "agy"))) {
        return { ok: true, message: "Antigravity is installed." };
      }
    } catch (error) {
      last = error instanceof Error ? error.message : last;
      try {
        mkdirSync(cacheDir(), { recursive: true });
        run("npm", ["install", "-g", name], { ...env, npm_config_cache: cacheDir() });
        if (existsSync(path.join(prefix(), "bin", "agy"))) {
          return { ok: true, message: "Antigravity is installed." };
        }
      } catch (retry) {
        last = retry instanceof Error ? retry.message : last;
      }
    }
  }
  try {
    run("bash", ["-lc", "curl -fsSL https://antigravity.google/cli/install.sh | bash"], env);
    if (binaryFor("agy") || existsSync(path.join(prefix(), "bin", "agy"))) {
      return { ok: true, message: "Antigravity is installed." };
    }
    return { ok: false, message: "The installer finished, and agy is still missing." };
  } catch (error) {
    const reason = error instanceof Error ? error.message : last;
    return {
      ok: false,
      message: `Antigravity could not be installed. ${reason.split("\n")[0]}`,
    };
  }
}
