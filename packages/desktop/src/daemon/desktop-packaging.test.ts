import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

function writeExecutable(filePath: string, contents: string): void {
  writeFileSync(filePath, contents, "utf8");
  chmodSync(filePath, 0o755);
}

function createFakeMacBundle(options: {
  includeHelper: boolean;
  helperProductName?: "KalFactory" | "KalFactory" | "openKals" | "openKal";
}): {
  root: string;
  shimPath: string;
} {
  const root = mkdtempSync(join(tmpdir(), "openkals-cli-shim-test-"));
  const appPath = join(root, "KalFactory.app");
  const contentsPath = join(appPath, "Contents");
  const resourcesPath = join(contentsPath, "Resources");
  const shimPath = join(resourcesPath, "bin", "openkals");
  const mainPath = join(contentsPath, "MacOS", "KalFactory");
  const helperProductName = options.helperProductName ?? "KalFactory";
  const helperPath = join(
    contentsPath,
    "Frameworks",
    `${helperProductName} Helper.app`,
    "Contents",
    "MacOS",
    `${helperProductName} Helper`,
  );

  mkdirSync(dirname(shimPath), { recursive: true });
  mkdirSync(dirname(mainPath), { recursive: true });
  copyFileSync(join(packageRoot, "bin", "openkals"), shimPath);
  chmodSync(shimPath, 0o755);

  writeExecutable(mainPath, "#!/bin/sh\necho main-executable\n");

  if (options.includeHelper) {
    mkdirSync(dirname(helperPath), { recursive: true });
    writeExecutable(
      helperPath,
      [
        "#!/bin/sh",
        'printf "helper env=%s/%s cli=%s\\n" "$ELECTRON_RUN_AS_NODE" "$OPENKALS_NODE_ENV" "$OPENKALS_CLI"',
        'printf "args=%s\\n" "$*"',
        "",
      ].join("\n"),
    );
  }

  return { root, shimPath };
}

describe("desktop packaging", () => {
  it("unpacks server zsh shell integration files for external shells", () => {
    const config = readFileSync(join(packageRoot, "electron-builder.yml"), "utf8");

    expect(config).toContain(
      "node_modules/@openkals/server/dist/server/terminal/shell-integration/**/*",
    );
    expect(config).not.toContain(
      "node_modules/@openkals/server/dist/src/terminal/shell-integration/**/*",
    );
  });

  it("excludes package debug/source files from the packaged app", () => {
    const config = readFileSync(join(packageRoot, "electron-builder.yml"), "utf8");

    expect(config).toContain("!**/*.map");
    expect(config).toContain("!node_modules/@openkals/*/src/**");
    expect(config).toContain("!node_modules/@openkals/**/*.test.*");
    expect(config).toContain("!node_modules/@openkals/**/*.spec.*");
  });

  it("excludes the bundled daemon web UI from the packaged app", () => {
    const config = readFileSync(join(packageRoot, "electron-builder.yml"), "utf8");

    expect(config).toContain("!node_modules/@openkals/server/dist/server/web-ui/**");
  });

  it("lets an ad-hoc signed Electron load its own frameworks", () => {
    const entitlements = readFileSync(
      join(packageRoot, "signing", "entitlements.mac.plist"),
      "utf8",
    );
    const inherit = readFileSync(
      join(packageRoot, "signing", "entitlements.mac.inherit.plist"),
      "utf8",
    );

    expect(entitlements).toContain("com.apple.security.cs.disable-library-validation");
    expect(inherit).toContain("com.apple.security.cs.disable-library-validation");
  });

  it("ships KalFactory as a bundled directory plugin", () => {
    const config = readFileSync(join(packageRoot, "electron-builder.yml"), "utf8");

    expect(config).toContain("from: resources/bundled-plugins/software-factory");
    expect(config).toContain("to: plugins/software-factory");
    expect(config).toContain("from: resources/bundled-plugins/profiler");
    expect(config).toContain("to: plugins/profiler");
    expect(config).toContain("from: resources/bundled-openwiki");
    expect(config).toContain("to: openwiki");
    expect(config).toContain("**/node_modules/**");
    expect(config).toContain("!**/node_modules/.bin/**");
    expect(config).toContain("node_modules/esbuild/**/*");
    expect(config).toContain("node_modules/@esbuild/**/*");
  });

  it("uses the server skill catalog without a duplicate desktop resource", () => {
    const config = readFileSync(join(packageRoot, "electron-builder.yml"), "utf8");
    const serverPackage = readFileSync(join(packageRoot, "..", "server", "package.json"), "utf8");
    const runtimeTrace = readFileSync(
      join(packageRoot, "..", "..", "scripts", "trace-daemon.mjs"),
      "utf8",
    );

    expect(config).not.toContain("from: ../../skills");
    expect(serverPackage).toContain("fs.rmSync('dist/server/skills',{recursive:true,force:true})");
    expect(serverPackage).toContain("fs.cpSync('../../skills','dist/server/skills'");
    expect(runtimeTrace).toContain('"packages/server/dist/server/skills/**"');
  });

  it("ships as the KalFactory desktop product", () => {
    const config = readFileSync(join(packageRoot, "electron-builder.yml"), "utf8");

    expect(config).toContain("appId: app.openfactory.desktop");
    expect(config).toContain("productName: KalFactory R Edition");
    expect(config).toContain("executableName: KalFactory");
    expect(config).toContain("name: KalFactory R Edition agent link");
    expect(config).toContain("name: KalFactory Google sign-in");
    expect(config).toContain('artifactName: "KalFactory-${version}-${arch}.${ext}"');
    expect(config).toContain('artifactName: "KalFactory-Setup-${version}-${arch}.${ext}"');
    expect(config).not.toContain('artifactName: "openKals-');
    expect(config).toContain("- openkals");
    expect(config).toContain("- openfactory");
    expect(config).toContain("owner: Kalmantic");
    expect(config).toContain("repo: KalFactory-core");
    expect(config).not.toContain("owner: openkals");
  });

  // electron-builder packs production dependencies declared in package.json into
  // app.asar. Runtime code in runtime-paths.ts and bin/openkals dynamically resolves
  // these workspace packages by string, so static analysis (TypeScript, Knip) cannot
  // see the link. If a runtime-required workspace dep is dropped from
  // dependencies, the build still succeeds but ships a broken bundle. This
  // assertion is the safety net.
  it("declares all workspace packages required at runtime", () => {
    const pkg = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
    };
    const deps = pkg.dependencies ?? {};

    for (const required of ["@openkals/cli", "@openkals/server"]) {
      expect(deps[required], `${required} must be declared in dependencies`).toBeTruthy();
    }
    expect(deps.firebase).toBeUndefined();
  });

  it("declares React as a desktop runtime dependency matching the plugin peer and lock", () => {
    const workspaceRoot = join(packageRoot, "..", "..");
    const desktop = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
    };
    const plugin = JSON.parse(
      readFileSync(join(workspaceRoot, "packages", "plugin", "package.json"), "utf8"),
    ) as {
      peerDependencies: Record<string, string>;
      peerDependenciesMeta?: Record<string, { optional?: boolean }>;
    };
    const app = JSON.parse(
      readFileSync(join(workspaceRoot, "packages", "app", "package.json"), "utf8"),
    ) as { dependencies: Record<string, string> };
    const lock = JSON.parse(readFileSync(join(workspaceRoot, "package-lock.json"), "utf8")) as {
      packages: Record<string, { dependencies?: Record<string, string>; version?: string }>;
    };
    const require = createRequire(join(packageRoot, "package.json"));
    const installed = JSON.parse(readFileSync(require.resolve("react/package.json"), "utf8")) as {
      version: string;
    };

    expect(desktop.dependencies.react).toBe("19.1.0");
    expect(plugin.peerDependencies.react).toBe(desktop.dependencies.react);
    expect(plugin.peerDependenciesMeta?.react?.optional).not.toBe(true);
    expect(app.dependencies.react).toBe(desktop.dependencies.react);
    expect(lock.packages["packages/desktop"].dependencies?.react).toBe(desktop.dependencies.react);
    expect(lock.packages["node_modules/react"].version).toBe(desktop.dependencies.react);
    expect(installed.version).toBe(desktop.dependencies.react);
  });

  it("launches the packaged macOS CLI through Helper instead of the main app executable", () => {
    if (process.platform === "win32") return;

    const bundle = createFakeMacBundle({ includeHelper: true });
    try {
      const result = spawnSync(bundle.shimPath, ["--version"], { encoding: "utf8" });

      expect(result.status).toBe(0);
      expect(result.stdout).toContain(`helper env=1/production cli=${bundle.shimPath}`);
      expect(result.stdout).toContain("node-entrypoint-runner.js");
      expect(result.stdout).toContain("node-script");
      expect(result.stdout).toContain("@openkals/cli/dist/index.js");
      expect(result.stdout).toContain("--version");
      expect(result.stdout).not.toContain("main-executable");
    } finally {
      rmSync(bundle.root, { recursive: true, force: true });
    }
  });

  it("launches the renamed Helper while retaining the legacy main executable", () => {
    if (process.platform === "win32") return;
    const bundle = createFakeMacBundle({
      includeHelper: true,
      helperProductName: "KalFactory",
    });
    try {
      const result = spawnSync(bundle.shimPath, ["--version"], { encoding: "utf8" });
      expect(result.status).toBe(0);
      expect(result.stdout).toContain(`helper env=1/production cli=${bundle.shimPath}`);
      expect(result.stdout).not.toContain("main-executable");
    } finally {
      rmSync(bundle.root, { recursive: true, force: true });
    }
  });

  it("launches the packaged macOS CLI through the openKal product Helper", () => {
    if (process.platform === "win32") return;

    const bundle = createFakeMacBundle({ includeHelper: true, helperProductName: "openKal" });
    try {
      const result = spawnSync(bundle.shimPath, ["--version"], { encoding: "utf8" });

      expect(result.status).toBe(0);
      expect(result.stdout).toContain(`helper env=1/production cli=${bundle.shimPath}`);
      expect(result.stdout).not.toContain("main-executable");
    } finally {
      rmSync(bundle.root, { recursive: true, force: true });
    }
  });

  it("fails packaged macOS CLI startup when Helper is missing", () => {
    if (process.platform === "win32") return;

    const bundle = createFakeMacBundle({ includeHelper: false });
    try {
      const result = spawnSync(bundle.shimPath, ["--version"], { encoding: "utf8" });

      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Bundled Helper executable not found");
      expect(result.stdout).not.toContain("main-executable");
    } finally {
      rmSync(bundle.root, { recursive: true, force: true });
    }
  });
});
