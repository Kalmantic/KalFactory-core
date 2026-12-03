import { execFileSync } from "node:child_process";
import type { Dirent } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestopenKalsDaemon } from "../test-utils/openkals-daemon.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("plugin handlers create workspaces and agents through their openKals API", async () => {
  const pluginDirectory = await mkdtemp(path.join(tmpdir(), "openkals-api-plugin-"));
  const workspaceDirectory = await mkdtemp(path.join(tmpdir(), "openkals-api-workspace-"));
  roots.push(pluginDirectory, workspaceDirectory);
  await writeFile(
    path.join(pluginDirectory, "openkals-plugin.json"),
    JSON.stringify({ id: "openkals-api" }),
  );
  await writeFile(
    path.join(pluginDirectory, "index.tsx"),
    `import { defineRpc, type PluginContext } from "@openkals/plugin";
import { z } from "zod";

const create = defineRpc({
  name: "create",
  input: z.object({ path: z.string() }),
  output: z.object({ workspaceId: z.string(), agentId: z.string() }),
});

export default function contribute(plugin: PluginContext) {
  plugin.handle(create, async ({ path }, { openkals }) => {
    const workspace = await openkals.workspaces.create({
      source: { kind: "directory", path },
      title: "Plugin workspace",
    });
    const agent = await workspace.agents.create({
      config: { provider: "codex/test" },
      prompt: "Created by a plugin handler",
    });
    return { workspaceId: workspace.id, agentId: agent.id };
  });
  return () => undefined;
}`,
  );

  const daemon = await createTestopenKalsDaemon();
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    appVersion: "0.4.0",
  });

  try {
    await client.connect();
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await expect(client.installDirectoryPlugin(pluginDirectory)).resolves.toMatchObject({
      id: "openkals-api",
      status: "running",
    });

    const created = await client.invokePluginRpc("openkals-api", "create", {
      path: workspaceDirectory,
    });

    expect(created).toEqual({
      workspaceId: expect.stringMatching(/^wks_/),
      agentId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    if (typeof created !== "object" || created === null) {
      throw new Error("Plugin returned an invalid creation result");
    }
    await client.removePlugin("openkals-api");
    const workspaces = await client.fetchWorkspaces();
    const agents = await client.fetchAgents();
    expect(workspaces.entries.map((workspace) => workspace.id)).toContain(
      Reflect.get(created, "workspaceId"),
    );
    expect(agents.entries.map((entry) => entry.agent.id)).toContain(
      Reflect.get(created, "agentId"),
    );
  } finally {
    await client.close().catch(() => undefined);
    await daemon.close();
  }
}, 60_000);

test("plugin workspace checkout rolls back a failed worktree before the same request retries", async () => {
  const pluginDirectory = await mkdtemp(path.join(tmpdir(), "openkals-api-retry-plugin-"));
  const fixtureRoot = await realpath(
    await mkdtemp(path.join(tmpdir(), "openkals-api-retry-repo-")),
  );
  const repoDirectory = path.join(fixtureRoot, "repo");
  const selectedDirectory = path.join(repoDirectory, "packages", "app");
  roots.push(pluginDirectory, fixtureRoot);

  await mkdir(selectedDirectory, { recursive: true });
  await writeFile(path.join(selectedDirectory, "source.txt"), "source bytes stay put\n");
  execFileSync("git", ["init", "-b", "main", repoDirectory], { stdio: "pipe" });
  execFileSync("git", ["config", "user.email", "test@openkals.local"], {
    cwd: repoDirectory,
    stdio: "pipe",
  });
  execFileSync("git", ["config", "user.name", "openKals Test"], {
    cwd: repoDirectory,
    stdio: "pipe",
  });
  execFileSync("git", ["add", "."], { cwd: repoDirectory, stdio: "pipe" });
  execFileSync(
    "git",
    ["-c", "commit.gpgsign=false", "commit", "-m", "source contains selected directory"],
    { cwd: repoDirectory, stdio: "pipe" },
  );
  execFileSync("git", ["checkout", "-b", "pr-head"], { cwd: repoDirectory, stdio: "pipe" });
  execFileSync("git", ["rm", "-r", "packages/app"], { cwd: repoDirectory, stdio: "pipe" });
  execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "remove selected directory"], {
    cwd: repoDirectory,
    stdio: "pipe",
  });
  execFileSync("git", ["checkout", "main"], { cwd: repoDirectory, stdio: "pipe" });

  const sourceBytes = await readFile(path.join(selectedDirectory, "source.txt"), "utf8");
  const sourceStatus = execFileSync("git", ["status", "--porcelain=v1"], {
    cwd: repoDirectory,
    encoding: "utf8",
  });
  await writeFile(
    path.join(pluginDirectory, "openkals-plugin.json"),
    JSON.stringify({ id: "openkals-api-worktree-retry" }),
  );
  await writeFile(
    path.join(pluginDirectory, "index.tsx"),
    `import { defineRpc, type PluginContext } from "@openkals/plugin";
import { z } from "zod";

const checkout = defineRpc({
  name: "checkout",
  input: z.object({ path: z.string(), requestId: z.string() }),
  output: z.object({ workspaceId: z.string(), directory: z.string() }),
});

export default function contribute(plugin: PluginContext) {
  plugin.handle(checkout, async ({ path, requestId }, { openkals }) => {
    const workspace = await openkals.workspaces.create({
      requestId,
      source: {
        kind: "worktree",
        cwd: path,
        action: "checkout",
        refName: "pr-head",
        worktreeSlug: "retry-pr",
      },
      title: "Retry PR checkout",
    });
    if (!workspace.directory) throw new Error("Created workspace has no directory");
    return { workspaceId: workspace.id, directory: workspace.directory };
  });
  return () => undefined;
}`,
  );

  const daemon = await createTestopenKalsDaemon({ mcpEnabled: false });
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    appVersion: "0.4.0",
  });
  const stableWorkspaceRequestId = "factory-pr-checkout-retry:workspace";

  try {
    await client.connect();
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await expect(client.installDirectoryPlugin(pluginDirectory)).resolves.toMatchObject({
      id: "openkals-api-worktree-retry",
      status: "running",
    });

    await expect(
      client.invokePluginRpc("openkals-api-worktree-retry", "checkout", {
        path: selectedDirectory,
        requestId: stableWorkspaceRequestId,
      }),
    ).rejects.toThrow("Selected project directory is missing from the worktree");

    const afterFailure = await client.fetchWorkspaces();
    expect(
      afterFailure.entries.filter((workspace) => workspace.workspaceKind === "worktree"),
    ).toEqual([]);
    expect(gitWorktreePaths(repoDirectory)).toEqual([repoDirectory]);
    expect(
      await findDirectoriesNamed(path.join(daemon.openkalsHome, "worktrees"), "retry-pr"),
    ).toEqual([]);
    expect(await readFile(path.join(selectedDirectory, "source.txt"), "utf8")).toBe(sourceBytes);
    expect(
      execFileSync("git", ["status", "--porcelain=v1"], {
        cwd: repoDirectory,
        encoding: "utf8",
      }),
    ).toBe(sourceStatus);

    execFileSync("git", ["branch", "-f", "pr-head", "main"], {
      cwd: repoDirectory,
      stdio: "pipe",
    });
    const retried = await client.invokePluginRpc("openkals-api-worktree-retry", "checkout", {
      path: selectedDirectory,
      requestId: stableWorkspaceRequestId,
    });
    expect(retried).toEqual({
      workspaceId: expect.stringMatching(/^wks_/),
      directory: expect.any(String),
    });
    if (typeof retried !== "object" || retried === null) {
      throw new Error("Plugin returned an invalid retry result");
    }
    const retriedDirectory = Reflect.get(retried, "directory") as string;
    const retriedWorkspaceId = Reflect.get(retried, "workspaceId") as string;
    const retriedWorktreeRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: retriedDirectory,
      encoding: "utf8",
    }).trim();

    const afterRetry = await client.fetchWorkspaces();
    expect(
      afterRetry.entries.filter((workspace) => workspace.workspaceKind === "worktree"),
    ).toHaveLength(1);
    expect(afterRetry.entries.map((workspace) => workspace.id)).toContain(retriedWorkspaceId);
    expect(path.basename(retriedWorktreeRoot)).toBe("retry-pr");
    expect(path.relative(retriedWorktreeRoot, retriedDirectory)).toBe(path.join("packages", "app"));
    expect(gitWorktreePaths(repoDirectory)).toEqual([repoDirectory, retriedWorktreeRoot]);
    const retryDirectories = await findDirectoriesNamed(
      path.join(daemon.openkalsHome, "worktrees"),
      "retry-pr",
    );
    expect(retryDirectories).toHaveLength(1);
    await expect(realpath(retryDirectories[0] ?? "")).resolves.toBe(retriedWorktreeRoot);
    expect(
      execFileSync("git", ["branch", "--show-current"], {
        cwd: retriedDirectory,
        encoding: "utf8",
      }).trim(),
    ).toBe("pr-head");
    expect(await readFile(path.join(retriedDirectory, "source.txt"), "utf8")).toBe(sourceBytes);
    expect(await readFile(path.join(selectedDirectory, "source.txt"), "utf8")).toBe(sourceBytes);
    expect(
      execFileSync("git", ["status", "--porcelain=v1"], {
        cwd: repoDirectory,
        encoding: "utf8",
      }),
    ).toBe(sourceStatus);
  } finally {
    await client.close().catch(() => undefined);
    await daemon.close();
  }
}, 60_000);

function gitWorktreePaths(cwd: string): string[] {
  return execFileSync("git", ["worktree", "list", "--porcelain"], {
    cwd,
    encoding: "utf8",
  })
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length));
}

async function findDirectoriesNamed(root: string, prefix: string): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      return [];
    }
    throw error;
  }
  const matches: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const child = path.join(root, entry.name);
    if (entry.name.startsWith(prefix)) matches.push(child);
    matches.push(...(await findDirectoriesNamed(child, prefix)));
  }
  return matches;
}

test("daemon config reload enables and disables configured plugins without restarting", async () => {
  const pluginDirectory = await mkdtemp(path.join(tmpdir(), "openkals-reload-plugin-"));
  const openkalsHomeRoot = await mkdtemp(path.join(tmpdir(), "openkals-reload-home-"));
  const openkalsHome = path.join(openkalsHomeRoot, ".openkals");
  roots.push(pluginDirectory, openkalsHomeRoot);
  await writeFile(
    path.join(pluginDirectory, "openkals-plugin.json"),
    JSON.stringify({ id: "reloadable-plugin" }),
  );
  await writeFile(
    path.join(pluginDirectory, "index.tsx"),
    `export default function contribute(plugin: unknown) {
  void plugin;
  return () => undefined;
    }`,
  );

  const plugins = {
    "reloadable-plugin": { source: "directory" as const, path: pluginDirectory, enabled: true },
  };
  await mkdir(openkalsHome, { recursive: true });
  await writeFile(
    path.join(openkalsHome, "config.json"),
    `${JSON.stringify({ version: 1, pluginsEnabled: false, plugins }, null, 2)}\n`,
  );
  const daemon = await createTestopenKalsDaemon({
    openkalsHomeRoot,
    cleanup: false,
    pluginsEnabled: false,
    plugins,
  });
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    appVersion: "0.4.0",
  });
  const configPath = path.join(daemon.openkalsHome, "config.json");

  async function setPluginsEnabled(enabled: boolean): Promise<void> {
    const config = JSON.parse(await readFile(configPath, "utf8"));
    await writeFile(
      configPath,
      `${JSON.stringify({ ...config, pluginsEnabled: enabled }, null, 2)}\n`,
    );
  }

  try {
    await client.connect();
    await expect(client.listPlugins()).resolves.toEqual([
      expect.objectContaining({ id: "reloadable-plugin", status: "disabled" }),
    ]);

    await setPluginsEnabled(true);
    await expect(client.reloadDaemonConfig()).resolves.toMatchObject({
      requestId: expect.any(String),
      appliedPaths: expect.arrayContaining(["pluginsEnabled"]),
      restartRequiredPaths: [],
      overrideControlledPaths: [],
    });
    await expect
      .poll(async () => (await client.listPlugins()).find(({ id }) => id === "reloadable-plugin"))
      .toMatchObject({ enabled: true, status: "running" });

    await setPluginsEnabled(false);
    await expect(client.reloadDaemonConfig()).resolves.toEqual({
      requestId: expect.any(String),
      appliedPaths: ["pluginsEnabled"],
      restartRequiredPaths: [],
      overrideControlledPaths: [],
    });
    await expect
      .poll(async () => (await client.listPlugins()).find(({ id }) => id === "reloadable-plugin"))
      .toMatchObject({ enabled: true, status: "disabled" });
  } finally {
    await client.close().catch(() => undefined);
    await daemon.close();
  }
}, 60_000);
