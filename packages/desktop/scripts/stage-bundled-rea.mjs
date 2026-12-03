#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import bundle from "./rea-bundle.cjs";

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const resources = path.join(desktop, "resources");
const destination = path.join(resources, "bundled-rea");

// No vendor code is evaluated here, including install/postinstall hooks.
export function stageRea() {
  if (process.platform !== "darwin" || process.arch !== "arm64") return;
  if (existsSync(destination)) {
    bundle.validateBundle(destination);
    console.log("Reusing unchanged, inventory-verified experimental REA bundle");
    return;
  }
  mkdirSync(resources, { recursive: true });
  const work = mkdtempSync(path.join(resources, ".rea-stage-"));
  const acquired = path.join(work, "acquired");
  const payload = path.join(work, "payload");
  mkdirSync(acquired, { mode: 0o700 });
  mkdirSync(payload, { mode: 0o700 });
  const userConfig = path.join(work, "empty-user.npmrc");
  const globalConfig = path.join(work, "empty-global.npmrc");
  for (const config of [userConfig, globalConfig])
    writeFileSync(config, "", { flag: "wx", mode: 0o600 });
  for (const name of ["package.json", "package-lock.json"]) {
    copyFileSync(path.join(desktop, "vendor/rea", name), path.join(acquired, name));
  }
  const install = spawnSync(
    "npm",
    ["ci", "--omit=dev", "--omit=optional", "--ignore-scripts", "--no-audit", "--no-fund"],
    {
      cwd: acquired,
      stdio: "inherit",
      timeout: 600000,
      env: {
        PATH: process.env.PATH,
        LANG: "en_US.UTF-8",
        npm_config_cache: path.join(work, "npm-cache"),
        npm_config_userconfig: userConfig,
        npm_config_globalconfig: globalConfig,
        npm_config_registry: "https://registry.npmjs.org",
        npm_config_ignore_scripts: "true",
      },
    },
  );
  if (install.error || install.status !== 0)
    throw new Error(`REA acquisition failed; retained ${work}`);
  for (const file of bundle.inventory(acquired, true)) {
    const target = path.join(payload, file.path);
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(path.join(acquired, file.path), target);
  }
  writeFileSync(
    path.join(payload, "manifest.json"),
    `${JSON.stringify(bundle.createManifest(payload), null, 2)}\n`,
    { flag: "wx" },
  );
  bundle.validateBundle(payload);
  bundle.copyBundle(payload, destination);
  // Preserve acquisition/cache evidence in the owned temporary root; never erase an unknown tree.
  console.log(
    `Staged experimental REA ${bundle.REA_VERSION}; runtime unverified. Acquisition retained: ${work}`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) stageRea();
