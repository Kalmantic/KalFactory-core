import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";

function regularContained(file: string, root: string): boolean {
  try {
    const relative = path.relative(root, file);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return false;
    let current = root;
    const rootStat = lstatSync(root);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return false;
    for (const component of relative.split(path.sep)) {
      current = path.join(current, component);
      if (lstatSync(current).isSymbolicLink()) return false;
    }
    return (
      lstatSync(file).isFile() && realpathSync(file).startsWith(`${realpathSync(root)}${path.sep}`)
    );
  } catch {
    return false;
  }
}

export function bundledReaEnvOverlay(input: {
  resourcesPath: string | undefined;
  nodeExecPath: string;
  platform: string;
  arch: string;
}): { OPENKALS_REA_BIN?: string; OPENKALS_REA_NODE?: string; OPENKALS_REA_MANIFEST?: string } {
  if (!input.resourcesPath || input.platform !== "darwin" || input.arch !== "arm64") return {};
  const root = path.join(input.resourcesPath, "rea");
  const cli = path.join(root, "node_modules/rea-agents/scripts/rea.mjs");
  const manifest = path.join(root, "manifest.json");
  const contents = path.dirname(input.resourcesPath);
  const frameworkRoot = path.join(contents, "Frameworks");
  try {
    const canonicalContents = realpathSync(contents);
    if (
      path.basename(input.resourcesPath) !== "Resources" ||
      lstatSync(input.resourcesPath).isSymbolicLink() ||
      realpathSync(input.resourcesPath) !== path.join(canonicalContents, "Resources") ||
      lstatSync(root).isSymbolicLink() ||
      realpathSync(root) !== path.join(canonicalContents, "Resources", "rea") ||
      lstatSync(frameworkRoot).isSymbolicLink() ||
      realpathSync(frameworkRoot) !== path.join(canonicalContents, "Frameworks")
    )
      return {};
  } catch {
    return {};
  }
  // resolveNodeExecPath can fall back to the GUI executable: never pass that fallback to REA.
  if (
    !/ Helper\.app\/Contents\/MacOS\/[^/]+ Helper$/u.test(input.nodeExecPath) ||
    !regularContained(input.nodeExecPath, frameworkRoot) ||
    !regularContained(cli, root) ||
    !regularContained(manifest, root)
  )
    return {};
  return {
    OPENKALS_REA_BIN: cli,
    OPENKALS_REA_NODE: input.nodeExecPath,
    OPENKALS_REA_MANIFEST: manifest,
  };
}
