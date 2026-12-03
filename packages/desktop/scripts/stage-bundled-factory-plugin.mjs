#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stageBundledFactoryPluginTree } from "./bundled-factory-plugin-stage.mjs";
import { resolveFactoryPluginCheckout } from "./checkout-factory-plugin-path.mjs";

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(desktopRoot, "..", "..");
const sourceRoot = resolveFactoryPluginCheckout(repoRoot);
if (!sourceRoot) {
  throw new Error("No Factory plugin checkout: a parked overlay sibling is not a pack source");
}
const destRoot = path.join(desktopRoot, "resources", "bundled-plugins", "software-factory");

function stagedDependencies(sourcePkg, hostRoot) {
  const deps = {};
  for (const [name, spec] of Object.entries(sourcePkg.dependencies ?? {})) {
    if (String(spec).startsWith("file:")) {
      const pkgFile = path.join(hostRoot, "node_modules", name, "package.json");
      if (!existsSync(pkgFile)) {
        throw new Error(`Cannot stage ${name}: missing ${pkgFile}`);
      }
      deps[name] = JSON.parse(readFileSync(pkgFile, "utf8")).version;
      continue;
    }
    deps[name] = spec;
  }
  return deps;
}

stageBundledFactoryPluginTree({ sourceRoot, destRoot });

const sourcePkg = JSON.parse(readFileSync(path.join(sourceRoot, "package.json"), "utf8"));
writeFileSync(
  path.join(destRoot, "package.json"),
  `${JSON.stringify(
    {
      name: "software-factory",
      private: true,
      version: "0.0.0",
      type: "module",
      dependencies: stagedDependencies(sourcePkg, repoRoot),
    },
    null,
    2,
  )}\n`,
);

const install = spawnSync("npm", ["install", "--omit=dev", "--no-fund", "--no-audit"], {
  cwd: destRoot,
  stdio: "inherit",
  env: process.env,
});
if (install.status !== 0) {
  throw new Error("Failed to install Software Factory runtime dependencies");
}

if (!existsSync(path.join(destRoot, "node_modules", "yaml"))) {
  throw new Error("Staged Factory plugin is missing yaml after npm install");
}
if (!existsSync(path.join(destRoot, "node_modules", "bytemd"))) {
  throw new Error("Staged Factory plugin is missing bytemd after npm install");
}

rmSync(path.join(destRoot, "node_modules", ".bin"), { recursive: true, force: true });

console.log(`Staged Software Factory plugin at ${destRoot}`);
