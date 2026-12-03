#!/usr/bin/env node
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const linearRuntimeFiles = Object.freeze([
  "index.tsx",
  "contracts.shared.ts",
  "linear-client.server.ts",
  "credentials.server.ts",
  "setup.client.tsx",
  "openkals-plugin.json",
]);

export function stageBundledLinearPlugin({ sourceRoot, destinationRoot }) {
  for (const name of linearRuntimeFiles) {
    if (!lstatSync(path.join(sourceRoot, name)).isFile()) {
      throw new Error(`Linear runtime source must be a regular file: ${name}`);
    }
  }
  if (existsSync(destinationRoot)) {
    if (!lstatSync(destinationRoot).isDirectory()) throw new Error("Invalid Linear staging root");
    for (const name of readdirSync(destinationRoot)) {
      if (
        !linearRuntimeFiles.includes(name) ||
        !lstatSync(path.join(destinationRoot, name)).isFile()
      ) {
        throw new Error("Linear staging contains unowned files; use a fresh build directory");
      }
    }
  }
  mkdirSync(destinationRoot, { recursive: true });
  for (const name of linearRuntimeFiles) {
    copyFileSync(path.join(sourceRoot, name), path.join(destinationRoot, name));
  }
  return destinationRoot;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const sourceRoot = path.resolve(desktopRoot, "../../plugins/linear");
  const destinationRoot = path.join(desktopRoot, "resources/bundled-plugins/linear");
  stageBundledLinearPlugin({ sourceRoot, destinationRoot });
  console.log(`Staged optional Linear plugin at ${destinationRoot}`);
}
