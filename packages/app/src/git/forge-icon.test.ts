import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { GitPullRequest } from "lucide-react-native";
import { getForgeBrandColorMapping, getForgeIconComponent } from "./forge-icon";
import { CLIENT_FORGE_VIEW_MODULES } from "./forges/view";

describe("getForgeIconComponent", () => {
  it("resolves the neutral pull-request icon for every registered forge module", () => {
    expect(CLIENT_FORGE_VIEW_MODULES.map((module) => module.id)).toEqual([
      "github",
      "gitlab",
      "gitea",
      "forgejo",
      "codeberg",
    ]);
    for (const module of CLIENT_FORGE_VIEW_MODULES) {
      expect(module.icon).toBe(GitPullRequest);
      expect(getForgeIconComponent(module.id)).toBe(GitPullRequest);
    }
  });

  it("falls back to the generic pull-request glyph for unknown icon kinds", () => {
    expect(getForgeIconComponent("some-unknown-forge")).toBe(GitPullRequest);
    expect(getForgeIconComponent("")).toBe(GitPullRequest);
  });
});

describe("getForgeBrandColorMapping", () => {
  it("returns null for every registered forge and unknown icon kind", () => {
    for (const module of CLIENT_FORGE_VIEW_MODULES) {
      expect(module.brandColor).toBeUndefined();
      expect(getForgeBrandColorMapping(module.id)).toBeNull();
    }
    expect(getForgeBrandColorMapping("some-unknown-forge")).toBeNull();
    expect(getForgeBrandColorMapping("")).toBeNull();
  });
});

const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const unlicensedMarkModules = [
  "github-icon.tsx",
  "gitlab-icon.tsx",
  "gitea-icon.tsx",
  "forgejo-icon.tsx",
  "codeberg-icon.tsx",
  "svg-path-icon.tsx",
];

function resolveSourceImport(from: string, specifier: string): string | null {
  let base: string;
  if (specifier.startsWith("@/")) {
    base = path.resolve(srcRoot, specifier.slice(2));
  } else if (specifier.startsWith(".")) {
    base = path.resolve(path.dirname(from), specifier);
  } else {
    return null;
  }
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
    if (/\.tsx?$/.test(candidate) && existsSync(candidate)) return candidate;
  }
  return null;
}

function sourceImportClosure(entry: string): Set<string> {
  const visited = new Set<string>();
  const pending = [entry];
  while (pending.length > 0) {
    const file = pending.pop()!;
    if (visited.has(file)) continue;
    visited.add(file);
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(
      /(?:import|export)\s+(?:[^"']*?\s+from\s+)?["']([^"']+)["']/g,
    )) {
      const imported = resolveSourceImport(file, match[1]);
      if (imported && imported.startsWith(`${srcRoot}${path.sep}`)) pending.push(imported);
    }
  }
  return visited;
}

describe("forge mark source boundary", () => {
  it("keeps unlicensed mark modules out of the forge renderer import closure", () => {
    const closure = sourceImportClosure(path.join(srcRoot, "git/forge-icon.tsx"));
    expect(closure.has(path.join(srcRoot, "git/forges/view.ts"))).toBe(true);
    for (const id of ["github", "gitlab", "gitea", "forgejo", "codeberg"]) {
      expect(closure.has(path.join(srcRoot, "git/forges", `${id}.view.tsx`))).toBe(true);
    }
    for (const asset of unlicensedMarkModules) {
      const file = path.join(srcRoot, "components/icons", asset);
      expect(closure.has(file), `${asset} must not enter the forge renderer`).toBe(false);
      expect(existsSync(file), `${asset} has no in-repo rights record`).toBe(false);
    }
  });
});
