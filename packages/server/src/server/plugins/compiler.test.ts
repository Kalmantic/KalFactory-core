import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parse } from "@babel/parser";
import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import {
  buildWithLiveService,
  compilePlugin,
  resolveExistingAsarUnpackedEsbuildBinary,
  unpackedEsbuildBinaryFromPackageDir,
} from "./compiler.js";

const asarEsbuildDir = path.join("Resources", "app.asar", "node_modules", "esbuild");

describe("asar esbuild binary resolution", () => {
  it("rewrites an asar package path to the unpacked platform binary", () => {
    expect(unpackedEsbuildBinaryFromPackageDir(asarEsbuildDir, "darwin", "arm64")).toBe(
      path.join(
        "Resources",
        "app.asar.unpacked",
        "node_modules",
        "@esbuild",
        "darwin-arm64",
        "bin",
        "esbuild",
      ),
    );
    expect(unpackedEsbuildBinaryFromPackageDir(asarEsbuildDir, "win32", "x64")).toBe(
      path.join(
        "Resources",
        "app.asar.unpacked",
        "node_modules",
        "@esbuild",
        "win32-x64",
        "esbuild.exe",
      ),
    );
  });

  it("ignores package paths that are not inside app.asar", () => {
    expect(
      unpackedEsbuildBinaryFromPackageDir(path.join("node_modules", "esbuild"), "darwin", "arm64"),
    ).toBeNull();
  });

  it("returns null when the unpacked binary is missing", () => {
    expect(
      resolveExistingAsarUnpackedEsbuildBinary(asarEsbuildDir, "darwin", "arm64", () => false),
    ).toBeNull();
  });

  it("returns the unpacked path when the binary exists", () => {
    expect(
      resolveExistingAsarUnpackedEsbuildBinary(asarEsbuildDir, "linux", "x64", () => true),
    ).toBe(
      path.join(
        "Resources",
        "app.asar.unpacked",
        "node_modules",
        "@esbuild",
        "linux-x64",
        "bin",
        "esbuild",
      ),
    );
  });
});

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

describe("esbuild's long-lived service", () => {
  it("starts a fresh service and builds again when the old one has died", async () => {
    let alive = false;
    const esbuild = {
      build: async (options: string) => {
        if (!alive) throw new Error("The service is no longer running: signal: killed");
        return `built ${options}`;
      },
      stop: async () => {
        alive = true;
      },
    };
    await expect(
      buildWithLiveService(
        () => esbuild.build("plugin"),
        () => esbuild.stop(),
      ),
    ).resolves.toBe("built plugin");
  });

  it("passes any other build error through", async () => {
    const esbuild = {
      build: async () => {
        throw new Error('Could not resolve "./missing"');
      },
      stop: async () => {},
    };
    await expect(
      buildWithLiveService(
        () => esbuild.build(),
        () => esbuild.stop(),
      ),
    ).rejects.toThrow("Could not resolve");
  });

  it("compiles a plugin again after esbuild's service process is killed", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "openkals-plugin-compiler-"));
    temporaryDirectories.push(directory);
    const entryPath = path.join(directory, "index.ts");
    await writeFile(
      entryPath,
      "export default function contribute(plugin: unknown) {\n  void plugin;\n  return () => undefined;\n}\n",
    );
    await compilePlugin(entryPath);
    // The service is esbuild's child process; kill it the way the OS would.
    const children = execFileSync("pgrep", ["-P", String(process.pid)], { encoding: "utf8" })
      .split("\n")
      .filter(Boolean)
      .filter((pid) =>
        execFileSync("ps", ["-o", "command=", "-p", pid], { encoding: "utf8" }).includes(
          "--service=",
        ),
      );
    expect(children.length).toBeGreaterThan(0);
    for (const pid of children) process.kill(Number(pid), "SIGKILL");
    await new Promise((resolve) => setTimeout(resolve, 200));
    await expect(compilePlugin(entryPath)).resolves.toMatchObject({
      serverBundle: expect.any(String),
    });
  });
});

describe("plugin author module externals", () => {
  // COMPAT(plugin-sdk-scope): plugins written against the unpublished @openkals/plugin name must
  // keep compiling. Drop that case with the specifiers in plugin-sdk-specifiers.ts.
  it.each(["@openkals/plugin", "@openkals/plugin"])(
    "leaves %s/server external in both bundles",
    async (sdk) => {
      const directory = await mkdtemp(path.join(tmpdir(), "openkals-plugin-compiler-"));
      temporaryDirectories.push(directory);
      const entryPath = path.join(directory, "index.ts");
      await writeFile(
        entryPath,
        `import type { PluginContext } from "${sdk}";
import { defineRpc } from "${sdk}/server";
import { z } from "zod";

const ping = defineRpc({
  name: "ping",
  input: z.object({}),
  output: z.object({ ok: z.boolean() }),
});

export default function contribute(plugin: PluginContext) {
  plugin.handle(ping, async () => ({ ok: true }));
  return () => undefined;
}
`,
      );

      const { clientBundle, serverBundle } = await compilePlugin(entryPath);
      expect(clientBundle).toContain(`${sdk}/server`);
      expect(serverBundle).toContain(`${sdk}/server`);
      expect(clientBundle).not.toContain("Invalid plugin RPC method");
      expect(serverBundle).not.toContain("Invalid plugin RPC method");
    },
  );
});

describe("plugin cleanup runtime boundaries", () => {
  it("allows a server-only cleanup behind the server contribution boundary", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "openkals-plugin-compiler-"));
    temporaryDirectories.push(directory);
    const entryPath = path.join(directory, "index.ts");
    await Promise.all([
      writeFile(
        entryPath,
        `import { shutdown } from "./runtime.server";

export default function contribute(plugin: any) {
  plugin.handle({}, () => undefined);
  if (!("handle" in plugin)) return () => undefined;
  return () => shutdown();
}
`,
      ),
      writeFile(path.join(directory, "runtime.server.ts"), "export function shutdown() {}\n"),
    ]);

    const { clientBundle } = await compilePlugin(entryPath);
    const evaluate: (source: string) => unknown = globalThis.eval;
    const factory = evaluate(clientBundle);

    expect(factory).toBeTypeOf("function");
    const exports = (factory as (require: (name: string) => unknown) => { default: unknown })(
      () => ({}),
    );
    expect(exports.default).toBeTypeOf("function");
    const cleanup = (exports.default as (plugin: object) => () => unknown)({});
    expect(cleanup()).toBeUndefined();
  });
});

describe("plugin client npm resolution", () => {
  it("bundles a package that only exposes module/main", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "openkals-plugin-compiler-"));
    temporaryDirectories.push(directory);
    const pkgRoot = path.join(directory, "node_modules", "wiki-mark");
    await mkdir(pkgRoot, { recursive: true });
    await writeFile(
      path.join(pkgRoot, "package.json"),
      `${JSON.stringify({
        name: "wiki-mark",
        version: "1.0.0",
        module: "./index.mjs",
        main: "./index.mjs",
      })}\n`,
    );
    await writeFile(path.join(pkgRoot, "index.mjs"), 'export const flag = "wiki-mark";\n');
    const entryPath = path.join(directory, "index.ts");
    await writeFile(
      entryPath,
      `import type { PluginContext } from "@openkals/plugin";
import { flag } from "wiki-mark";

export default function contribute(plugin: PluginContext) {
  void flag;
  return () => undefined;
}
`,
    );
    const { clientBundle } = await compilePlugin(entryPath);
    expect(clientBundle).toContain("wiki-mark");
  });
});

function countAsyncFunctions(node: unknown): number {
  if (Array.isArray(node)) {
    return node.reduce<number>((count, child) => count + countAsyncFunctions(child), 0);
  }
  if (node === null || typeof node !== "object") return 0;
  const type = Reflect.get(node, "type");
  const ownCount =
    Reflect.get(node, "async") === true &&
    (type === "ArrowFunctionExpression" ||
      type === "FunctionExpression" ||
      type === "FunctionDeclaration")
      ? 1
      : 0;
  return (
    ownCount +
    Object.values(node).reduce<number>((count, child) => count + countAsyncFunctions(child), 0)
  );
}

describe("plugin client async callback compilation", () => {
  it("lowers invoked client async callbacks while preserving server success and rejection", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "openkals-plugin-compiler-"));
    temporaryDirectories.push(directory);
    const entryPath = path.join(directory, "index.ts");
    await Promise.all([
      writeFile(
        entryPath,
        `import { clientProbe } from "./probe.client";

export default function contribute(plugin: any) {
  plugin.addSurface("probe", clientProbe);
  plugin.handle({}, async (reject: boolean) => {
    const value = await Promise.resolve("ready");
    if (reject) throw new Error("server rejected");
    return \`server \${value}\`;
  });
  return () => undefined;
}
`,
      ),
      writeFile(
        path.join(directory, "probe.client.ts"),
        `export function clientProbe() {
  return async (reject: boolean) => {
    const value = await Promise.resolve("ready");
    if (reject) throw new Error("client rejected");
    return \`client \${value}\`;
  };
}
`,
      ),
    ]);

    const { clientBundle, serverBundle } = await compilePlugin(entryPath);
    expect(countAsyncFunctions(parse(clientBundle, { sourceType: "script" }))).toBe(0);
    expect(countAsyncFunctions(parse(serverBundle, { sourceType: "script" }))).toBeGreaterThan(0);

    const evaluate: (source: string) => unknown = globalThis.eval;
    const clientExports = (
      evaluate(clientBundle) as (require: (name: string) => unknown) => {
        default: (plugin: object) => () => void;
      }
    )(() => ({}));
    let clientSurface: unknown;
    clientExports.default({
      addSurface: (_id: string, surface: unknown) => {
        clientSurface = surface;
      },
    });
    expect(clientSurface).toBeTypeOf("function");
    const clientCallback = (clientSurface as () => (reject: boolean) => Promise<string>)();
    await expect(clientCallback(false)).resolves.toBe("client ready");
    await expect(clientCallback(true)).rejects.toThrow("client rejected");

    const serverExports = (
      evaluate(serverBundle) as (require: (name: string) => unknown) => {
        default: (plugin: object) => () => void;
      }
    )(() => ({}));
    let serverCallback: unknown;
    serverExports.default({
      handle: (_rpc: unknown, callback: unknown) => {
        serverCallback = callback;
      },
    });
    expect(serverCallback).toBeTypeOf("function");
    await expect((serverCallback as (reject: boolean) => Promise<string>)(false)).resolves.toBe(
      "server ready",
    );
    await expect((serverCallback as (reject: boolean) => Promise<string>)(true)).rejects.toThrow(
      "server rejected",
    );
  });
});

it("keeps trusted handler context server-only with no client Node closure", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "plugin-host-type-"));
  temporaryDirectories.push(directory);
  const entry = path.join(directory, "index.ts");
  await writeFile(
    entry,
    `import {defineRpc,type PluginContext,type PluginTrustedHostContext} from "@openkals/plugin";import {z} from "zod";const rpc=defineRpc({name:"host",input:z.object({}),output:z.object({available:z.boolean()})});export default function contribute(plugin:PluginContext){plugin.handle(rpc,(_,context)=>{const host:PluginTrustedHostContext|undefined=context.host;return {available:!!host?.packagedRuntime};});return()=>undefined;}`,
  );
  const result = await compilePlugin(entry);
  expect(result.serverBundle).toContain("packagedRuntime");
  expect(result.clientBundle).not.toContain("packagedRuntime");
  expect(result.clientBundle).not.toContain("node:path");
  expect(result.clientBundle).not.toContain("W9YFTLP24W");
});
