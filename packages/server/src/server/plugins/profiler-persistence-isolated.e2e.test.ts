import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, test } from "vitest";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestopenKalsDaemon } from "../test-utils/openkals-daemon.js";

test.skipIf(!process.env.PROFILER_SYNTHETIC_HOME)(
  "registered Profiler RPC survives plugin reload through an isolated daemon",
  async () => {
    expect(path.resolve(os.homedir())).toBe(path.resolve(process.env.PROFILER_SYNTHETIC_HOME!));
    expect(process.env.XDG_CONFIG_HOME).toBe(path.join(os.homedir(), "config"));
    expect(process.env.CODEX_HOME).toBe(path.join(os.homedir(), ".codex"));
    const root = await mkdtemp(path.join(os.tmpdir(), "profiler-real-host-"));
    const repo = path.join(root, "synthetic-repository");
    const staged = path.join(root, "staged-profiler");
    const hostRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");
    const { profilerRuntimeFiles, resolveProfilerSource } = await import(
      pathToFileURL(
        path.join(hostRoot, "packages/desktop/scripts/stage-bundled-profiler-plugin.mjs"),
      ).href
    );
    const pluginRoot: string = resolveProfilerSource(hostRoot);
    await Promise.all([mkdir(repo), mkdir(staged)]);
    await writeFile(path.join(repo, "README.md"), "# Synthetic repository\n");
    execFileSync("git", ["init", "--quiet", repo]);
    const initial = (await readdir(repo)).sort();
    for (const name of profilerRuntimeFiles)
      await cp(path.join(pluginRoot, name), path.join(staged, name));
    await cp(path.join(pluginRoot, "package.json"), path.join(staged, "package.json"));
    await symlink(path.join(pluginRoot, "node_modules"), path.join(staged, "node_modules"), "dir");
    const daemon = await createTestopenKalsDaemon({ mcpEnabled: false, relayEnabled: false });
    const client = new DaemonClient({
      url: `ws://127.0.0.1:${daemon.port}/ws`,
      appVersion: "1.2.95",
    });
    try {
      await client.connect();
      await client.patchDaemonConfig({ pluginsEnabled: true });
      await client.installDirectoryPlugin(staged);
      const start = "profiler.repo_insights.start.request";
      const status = "profiler.repo_insights.status.request";
      expect(await client.invokePluginRpc("profiler", start, { cwd: repo })).toMatchObject({
        state: "pending",
      });
      let ready: unknown;
      for (let i = 0; i < 300; i++) {
        ready = await client.invokePluginRpc("profiler", status, { cwd: repo });
        if (ready && typeof ready === "object" && "state" in ready && ready.state !== "pending")
          break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(ready).toMatchObject({ state: "ready", error: null });
      const scope = path.join(daemon.openkalsHome, "plugin-runtime");
      const installation = (await readdir(scope))[0]!;
      const store = path.join(scope, installation, "repo-insights", "v1");
      const names = await readdir(store);
      expect(names).toHaveLength(1);
      expect(await readFile(path.join(store, names[0]!), "utf8")).not.toContain(repo);
      await client.reloadPlugin("profiler");
      expect(await client.invokePluginRpc("profiler", status, { cwd: repo })).toEqual(ready);
      expect(await client.invokePluginRpc("profiler", start, { cwd: repo })).toEqual(ready);
      expect((await readdir(repo)).sort()).toEqual(initial);
      expect(await readdir(os.homedir())).toEqual([]);
    } finally {
      await client.close();
      await daemon.close();
      await rm(root, { recursive: true, force: true });
    }
  },
  60_000,
);
