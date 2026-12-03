import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

interface CheckoutBuildContract {
  name: string;
  command: string;
  source: string;
  output: string;
}

const CHECKOUT_CONTRACTS: readonly CheckoutBuildContract[] = [
  {
    name: "Protocol",
    command: "npm run build:client",
    source: "packages/protocol/src",
    output: "packages/protocol/dist/messages.js",
  },
  {
    name: "Client",
    command: "npm run build:client",
    source: "packages/client/src",
    output: "packages/client/dist/index.js",
  },
  {
    name: "Server",
    command: "npm run build:server",
    source: "packages/server/src",
    output: "packages/server/dist/server/server/exports.js",
  },
];

export function staleCheckoutBuildMessage(input: {
  sourceNewestMs: number | null;
  outputMtimeMs: number | null;
  name: string;
  command: string;
}): string | null {
  if (input.sourceNewestMs === null) return null;
  if (input.outputMtimeMs !== null && input.outputMtimeMs >= input.sourceNewestMs) return null;
  return [
    "Development packages need rebuilding",
    `${input.name} output is older than its source. Run \`${input.command}\`.`,
  ].join("\n");
}

export function newestFileMtimeMs(directory: string): number | null {
  let entries: string[];
  try {
    entries = readdirSync(directory, { recursive: true }).map(String);
  } catch {
    return null;
  }
  let newest: number | null = null;
  for (const entry of entries) {
    const normalized = entry.replaceAll("\\", "/");
    if (normalized.includes("/generated/") || normalized.startsWith("generated/")) continue;
    if (normalized.endsWith(".test.ts") || normalized.endsWith(".test.tsx")) continue;
    const path = join(directory, entry);
    try {
      const stat = statSync(path);
      if (!stat.isFile()) continue;
      if (newest === null || stat.mtimeMs > newest) newest = stat.mtimeMs;
    } catch {
      continue;
    }
  }
  return newest;
}

export function fileMtimeMs(file: string): number | null {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return null;
  }
}

export function findCheckoutRoot(startFile: string): string | null {
  let current = dirname(startFile);
  for (let depth = 0; depth < 8; depth += 1) {
    if (existsSync(join(current, "packages/protocol/src"))) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
  return null;
}

export function checkoutBuildWarning(root: string): string | null {
  for (const contract of CHECKOUT_CONTRACTS) {
    const message = staleCheckoutBuildMessage({
      sourceNewestMs: newestFileMtimeMs(join(root, contract.source)),
      outputMtimeMs: fileMtimeMs(join(root, contract.output)),
      name: contract.name,
      command: contract.command,
    });
    if (message) return message;
  }
  return null;
}

export function isDevelopmentCliEntry(argv1: string | undefined): boolean {
  if (!argv1) return false;
  return /\/packages\/cli\/(?:src\/index\.(?:js|ts)|dist\/index\.js|bin\/openkals)$/.test(
    argv1.replaceAll("\\", "/"),
  );
}

export function runCheckoutBuildPreflight(argv1: string | undefined, moduleFile: string): void {
  if (process.env.VITEST) return;
  if (!isDevelopmentCliEntry(argv1)) return;
  const root = findCheckoutRoot(moduleFile);
  if (!root) return;
  const warning = checkoutBuildWarning(root);
  if (!warning) return;
  process.stderr.write(`${warning}\n`);
  process.exit(1);
}

runCheckoutBuildPreflight(process.argv[1], fileURLToPath(import.meta.url));
