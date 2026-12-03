const fs = require("fs");
const path = require("path");

const { smokePackagedDesktopApp } = require("../e2e/packaged-app-smoke.js");
const { resolvePackagedResourcesDir } = require("./packaged-app-path.cjs");
const { rebuildAndVerifyBundledOpenWiki } = require("./bundled-openwiki-native.cjs");
const { copyBundle: copyReaBundle } = require("./rea-bundle.cjs");

// electron-builder arch enum → Node.js arch string
const ARCH_MAP = { 0: "ia32", 1: "x64", 2: "armv7l", 3: "arm64", 4: "universal" };

const RIPGREP_PLATFORM_DIR = {
  darwin: { arm64: "arm64-darwin", x64: "x64-darwin" },
  linux: { arm64: "arm64-linux", x64: "x64-linux" },
  win32: { arm64: "arm64-win32", x64: "x64-win32" },
};

function rmSafe(target) {
  fs.rmSync(target, { recursive: true, force: true });
}

function pruneChildrenExcept(parent, keep) {
  if (!fs.existsSync(parent)) return;
  for (const entry of fs.readdirSync(parent)) {
    if (!keep.has(entry)) {
      rmSafe(path.join(parent, entry));
    }
  }
}

function pruneClaudeAgentSdk(nodeModules, platform, arch) {
  const vendorRoot = path.join(nodeModules, "@anthropic-ai", "claude-agent-sdk", "vendor");
  const keepName = RIPGREP_PLATFORM_DIR[platform]?.[arch];
  if (keepName) {
    pruneChildrenExcept(path.join(vendorRoot, "ripgrep"), new Set(["COPYING", keepName]));
    pruneChildrenExcept(path.join(vendorRoot, "tree-sitter-bash"), new Set([keepName]));
  }

  // SDK ≥0.2.113 ships per-platform Claude Code binaries via optionalDependencies
  // (~210 MB each). openKals requires user-installed `claude` on PATH, matching how
  // Codex/OpenCode are integrated, so drop every bundled copy.
  const anthropicDir = path.join(nodeModules, "@anthropic-ai");
  if (fs.existsSync(anthropicDir)) {
    for (const entry of fs.readdirSync(anthropicDir)) {
      if (entry.startsWith("claude-agent-sdk-")) {
        rmSafe(path.join(anthropicDir, entry));
      }
    }
  }
}

function pruneNodePty(nodeModules, platform, arch) {
  const prebuilds = path.join(nodeModules, "node-pty", "prebuilds");
  pruneChildrenExcept(prebuilds, new Set([`${platform}-${arch}`]));

  if (platform !== "win32") {
    rmSafe(path.join(nodeModules, "node-pty", "third_party"));
  }
}

function pruneSharpLibvips(nodeModules, platform, arch) {
  const prefix = `sharp-libvips-${platform}-${arch}`;
  const imgDir = path.join(nodeModules, "@img");
  if (!fs.existsSync(imgDir)) return;

  for (const entry of fs.readdirSync(imgDir)) {
    if (
      entry.startsWith("sharp-") &&
      entry !== prefix &&
      !entry.startsWith(`sharp-${platform}-${arch}`)
    ) {
      rmSafe(path.join(imgDir, entry));
    }
  }
}

function pruneNativeModules(resourcesDir, platform, arch) {
  const nodeModules = path.join(resourcesDir, "app.asar.unpacked", "node_modules");
  if (!fs.existsSync(nodeModules)) return;

  const before = dirSizeSync(nodeModules);

  pruneClaudeAgentSdk(nodeModules, platform, arch);
  pruneNodePty(nodeModules, platform, arch);
  pruneSharpLibvips(nodeModules, platform, arch);

  const after = dirSizeSync(nodeModules);
  const savedMB = ((before - after) / 1024 / 1024).toFixed(1);
  console.log(`Pruned native modules: ${savedMB} MB removed (${fmtMB(before)} → ${fmtMB(after)})`);
}

function dirSizeSync(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) {
      try {
        total += fs.statSync(path.join(entry.parentPath || entry.path, entry.name)).size;
      } catch {}
    }
  }
  return total;
}

function fmtMB(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function stripUnsafeSymlinks(root) {
  if (!fs.existsSync(root)) {
    return;
  }
  for (const entry of fs.readdirSync(root, { withFileTypes: true, recursive: true })) {
    const full = path.join(entry.parentPath || entry.path, entry.name);
    if (!entry.isSymbolicLink()) {
      continue;
    }
    const target = fs.readlinkSync(full);
    const resolved = path.resolve(path.dirname(full), target);
    if (resolved === root || resolved.startsWith(`${root}${path.sep}`)) {
      continue;
    }
    fs.unlinkSync(full);
  }
}

function copyBundledPluginModules(resourcesDir, stagedName, resourceRelative) {
  const destRoot = path.join(resourcesDir, resourceRelative);
  const sourceModules = path.join(
    __dirname,
    "..",
    "resources",
    "bundled-plugins",
    stagedName,
    "node_modules",
  );
  if (!fs.existsSync(destRoot) || !fs.existsSync(sourceModules)) {
    return;
  }
  const destModules = path.join(destRoot, "node_modules");
  // Replace links left by extraResources, then resolve npm file: dependencies
  // before copying. A staging link must not become a packaged dependency.
  rmSafe(destModules);
  fs.mkdirSync(destModules, { recursive: true });
  for (const name of fs.readdirSync(sourceModules)) {
    if (name === ".bin") continue;
    fs.cpSync(fs.realpathSync(path.join(sourceModules, name)), path.join(destModules, name), {
      recursive: true,
      force: true,
      dereference: true,
    });
  }
  rmSafe(path.join(destModules, ".bin"));
  stripUnsafeSymlinks(destRoot);
}

function copyBundledOpenWiki(resourcesDir) {
  const destRoot = path.join(resourcesDir, "openwiki");
  const sourceModules = path.join(__dirname, "..", "resources", "bundled-openwiki", "node_modules");
  if (!fs.existsSync(destRoot) || !fs.existsSync(sourceModules)) {
    return;
  }
  const destModules = path.join(destRoot, "node_modules");
  fs.cpSync(sourceModules, destModules, { recursive: true, force: true, dereference: true });
  rmSafe(path.join(destModules, ".bin"));
  stripUnsafeSymlinks(destRoot);
}

function copyDefaultRea({ resourcesDir }) {
  copyReaBundle(
    path.join(__dirname, "..", "resources", "bundled-rea"),
    path.join(resourcesDir, "rea"),
  );
}

function createAfterPackHandler({ stageRea = copyDefaultRea } = {}) {
  return async function afterPack(context) {
    const platform = context.electronPlatformName;
    const arch = ARCH_MAP[context.arch] || process.arch;
    const resourcesDir = resolvePackagedResourcesDir(context);

    copyBundledPluginModules(resourcesDir, "software-factory", "plugins/software-factory");
    copyBundledPluginModules(resourcesDir, "profiler", "plugins/profiler");
    copyBundledOpenWiki(resourcesDir);
    // electron-builder filters node_modules from extraResources. Copy the complete
    // inventory-bound REA closure ourselves, refusing any existing/partial payload.
    if (platform === "darwin" && arch === "arm64") {
      await stageRea({ context, resourcesDir });
    }
    await rebuildAndVerifyBundledOpenWiki(context);
    stripUnsafeSymlinks(path.join(resourcesDir, "openwiki"));
    pruneNativeModules(resourcesDir, platform, arch);

    if (platform === "linux" || platform === "win32") {
      if (arch !== process.arch) {
        console.log(
          `Skipping packaged-app smoke: build arch ${arch} differs from host ${process.arch}.`,
        );
      } else {
        await smokeUnpackedAppIfRequested(context.appOutDir);
      }
    }
  };
}

exports.createAfterPackHandler = createAfterPackHandler;
exports.default = createAfterPackHandler();

async function smokeUnpackedAppIfRequested(appOutDir) {
  if (process.env.OPENKALS_DESKTOP_SMOKE !== "1") {
    return;
  }

  await smokePackagedDesktopApp({
    appPath: appOutDir,
  });
}
