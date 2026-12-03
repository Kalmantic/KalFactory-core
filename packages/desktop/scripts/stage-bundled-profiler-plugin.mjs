#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(desktopRoot, "..", "..");
const profilerSource = resolveProfilerSource(repoRoot);
const destRoot = path.join(desktopRoot, "resources", "bundled-plugins", "profiler");
export const profilerRuntimeFiles = [
  "LICENSE",
  "index.tsx",
  "openkals-plugin.json",
  "openkals-plugin.d.ts",
  "report.server.ts",
  "report.shared.ts",
  "report-screen.ts",
  "report-shape.ts",
  "repo-insights.server.ts",
  "repo-insights-store.server.ts",
  "repo-insights-schema.ts",
  "repo-insights.shared.ts",
  "repo-insights-shape.ts",
];

export function resolveAidaSource(hostRoot, env = process.env) {
  const override = env.OPENKALS_AIDASCORE_SOURCE;
  if (override === undefined) {
    return path.join(resolveProfilerSource(hostRoot, env), "packages", "aidascore");
  }
  if (!path.isAbsolute(override)) {
    throw new Error("OPENKALS_AIDASCORE_SOURCE must be an absolute path");
  }
  return override;
}

export function resolveProfilerSource(hostRoot, env = process.env) {
  const override = env.OPENKALS_PROFILER_SOURCE;
  if (override === undefined) return path.resolve(hostRoot, "..", "Software-Factory-Inspector");
  if (!path.isAbsolute(override)) {
    throw new Error("OPENKALS_PROFILER_SOURCE must be an absolute path");
  }
  return override;
}

function stageBundledProfilerPlugin() {
  const aidaSource = resolveAidaSource(repoRoot);
  if (!existsSync(path.join(profilerSource, "openkals-plugin.json"))) {
    throw new Error(`Profiler plugin checkout is missing: ${profilerSource}`);
  }
  if (!existsSync(path.join(aidaSource, "dist", "index.js"))) {
    throw new Error(`AIdaScore dist is missing. Run npm run build in ${aidaSource}`);
  }

  rmSync(destRoot, { recursive: true, force: true });
  mkdirSync(destRoot, { recursive: true });
  for (const name of profilerRuntimeFiles) {
    cpSync(path.join(profilerSource, name), path.join(destRoot, name));
  }

  const aidaDest = path.join(destRoot, "vendor", "aidascore");
  mkdirSync(aidaDest, { recursive: true });
  cpSync(path.join(aidaSource, "package.json"), path.join(aidaDest, "package.json"));
  cpSync(path.join(aidaSource, "LICENSE"), path.join(aidaDest, "LICENSE"));
  cpSync(path.join(aidaSource, "dist"), path.join(aidaDest, "dist"), { recursive: true });

  const profilerPkg = JSON.parse(readFileSync(path.join(profilerSource, "package.json"), "utf8"));
  writeFileSync(
    path.join(destRoot, "package.json"),
    `${JSON.stringify(
      {
        name: "profiler",
        private: true,
        version: profilerPkg.version ?? "0.1.0",
        type: "module",
        dependencies: {
          aidascore: "file:./vendor/aidascore",
          zod: profilerPkg.dependencies?.zod ?? "^4.4.3",
        },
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
    throw new Error("Failed to install Profiler runtime dependencies");
  }
  if (!existsSync(path.join(destRoot, "node_modules", "aidascore", "dist", "index.js"))) {
    throw new Error("Staged Profiler plugin is missing aidascore");
  }
  if (!existsSync(path.join(destRoot, "node_modules", "zod", "package.json"))) {
    throw new Error("Staged Profiler plugin is missing zod");
  }
  rmSync(path.join(destRoot, "node_modules", ".bin"), { recursive: true, force: true });
  console.log(`Staged Profiler plugin at ${destRoot}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  stageBundledProfilerPlugin();
}
