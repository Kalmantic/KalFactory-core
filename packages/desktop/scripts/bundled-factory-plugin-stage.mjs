import { cpSync, existsSync, lstatSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";

const ROOT_RUNTIME_FILES = new Set([
  "index.ts",
  "openkals-plugin.d.ts",
  "openkals-plugin.json",
  "package.json",
  "tsconfig.json",
]);

const EXCLUDED_PATH_SEGMENTS = new Set([
  ".dev",
  ".git",
  ".openfactory",
  ".qa",
  "__pycache__",
  "artifacts",
  "coverage",
  "credentials",
  "dist",
  "fixtures",
  "keys",
  "node_modules",
  "secrets",
  "test-fixtures",
  "test-results",
]);

const RUNTIME_SOURCE_EXTENSIONS = new Set([
  ".json",
  ".md",
  ".mjs",
  ".py",
  ".ts",
  ".tsx",
  ".yaml",
  ".yml",
]);
const PRIVATE_MATERIAL_EXTENSIONS = new Set([
  ".cer",
  ".crt",
  ".der",
  ".key",
  ".keystore",
  ".p12",
  ".pem",
  ".pfx",
]);
const PRIVATE_MATERIAL_NAMES = new Set([
  "credential.json",
  "credentials.json",
  "id_ed25519",
  "id_rsa",
  "service-account.json",
  "service_account.json",
]);

function relativeParts(sourceRoot, candidate) {
  const relative = path.relative(sourceRoot, candidate);
  if (!relative) return [];
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return null;
  }
  return relative.split(path.sep);
}

function isPrivateMaterial(base) {
  const lower = base.toLowerCase();
  if (lower === ".npmrc" || lower === ".env" || lower.startsWith(".env.")) return true;
  if (PRIVATE_MATERIAL_NAMES.has(lower)) return true;
  if (PRIVATE_MATERIAL_EXTENSIONS.has(path.extname(lower))) return true;
  return /(?:^|[._-])(?:credential|credentials|secret|secrets|service[_-]?account)(?:[._-]|$)/.test(
    lower,
  );
}

function isTestFile(base) {
  return /\.(?:spec|test)\.[cm]?[jt]sx?$/i.test(base);
}

/**
 * Returns whether a source path belongs in a packaged Factory runtime.
 *
 * The source root is allowlisted. Runtime source is limited to `src/` plus
 * the manifest, entry point, TypeScript declaration/configuration, and source
 * package manifest needed by the stage script. Symlinks never cross the
 * packaging boundary.
 */
export function shouldStageFactoryPluginPath(sourceRoot, candidate) {
  const parts = relativeParts(sourceRoot, candidate);
  if (parts === null) return false;
  if (parts.length === 0) return !lstatSync(sourceRoot).isSymbolicLink();
  if (parts.some((part) => EXCLUDED_PATH_SEGMENTS.has(part.toLowerCase()))) return false;

  const base = parts.at(-1);
  if (isPrivateMaterial(base) || isTestFile(base)) return false;

  let stat;
  try {
    stat = lstatSync(candidate);
  } catch {
    return false;
  }
  if (stat.isSymbolicLink()) return false;

  if (stat.isDirectory()) return parts[0] === "src";

  if (parts.length === 1) return ROOT_RUNTIME_FILES.has(base);
  if (parts[0] !== "src") return false;
  return RUNTIME_SOURCE_EXTENSIONS.has(path.extname(base).toLowerCase());
}

export function stageBundledFactoryPluginTree({ sourceRoot, destRoot }) {
  const sourceStat = lstatSync(sourceRoot);
  if (!sourceStat.isDirectory() || sourceStat.isSymbolicLink()) {
    throw new Error("Software Factory source must be a real directory, not a symlink");
  }
  if (!existsSync(path.join(sourceRoot, "openkals-plugin.json"))) {
    throw new Error(`Software Factory plugin not found at ${sourceRoot}`);
  }
  rmSync(destRoot, { recursive: true, force: true });
  mkdirSync(destRoot, { recursive: true });
  cpSync(sourceRoot, destRoot, {
    recursive: true,
    filter: (candidate) => shouldStageFactoryPluginPath(sourceRoot, candidate),
  });
}
