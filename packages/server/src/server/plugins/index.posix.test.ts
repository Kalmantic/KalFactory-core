import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DaemonConfigStore } from "../daemon-config-store.js";
import { PluginService } from "./index.js";

const roots: string[] = [];

async function createPlugin(id: string, source: string): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "openkals-plugin-service-"));
  roots.push(directory);
  await writeFile(path.join(directory, "openkals-plugin.json"), JSON.stringify({ id }));
  await writeFile(path.join(directory, "index.tsx"), source);
  return directory;
}

function createStore(
  home: string,
  plugins: Record<string, { source: "directory"; path: string; enabled?: boolean }> = {},
): DaemonConfigStore {
  return new DaemonConfigStore(home, {
    mcp: { injectIntoAgents: true },
    browserTools: { enabled: false },
    providers: {},
    metadataGeneration: { providers: [] },
    autoArchiveAfterMerge: false,
    enableTerminalAgentHooks: false,
    appendSystemPrompt: "",
    pluginsEnabled: true,
    plugins,
  });
}

function createService(
  home: string,
  plugins: Record<string, { source: "directory"; path: string; enabled?: boolean }> = {},
  runtime?: ConstructorParameters<typeof PluginService>[2],
): PluginService {
  return bindTestSessionHost(
    new PluginService(pino({ level: "silent" }), createStore(home, plugins), runtime),
  );
}

function bindTestSessionHost(service: PluginService): PluginService {
  service.bindopenKalsSessionHost({
    async attachPluginSocket(_pluginId, socket) {
      const closed = new Promise<void>((resolve) => socket.once("close", resolve));
      socket.on("message", (data) => {
        if (typeof data !== "string") return;
        const message = JSON.parse(data);
        if (message.type !== "hello") return;
        socket.send(
          JSON.stringify({
            type: "session",
            message: {
              type: "status",
              payload: {
                status: "server_info",
                serverId: "plugin-service-test",
                hostname: "plugin-service-test",
                version: "0.4.0",
                features: {},
              },
            },
          }),
        );
      });
      return { closed };
    },
  });
  return service;
}

function catalogIds(service: PluginService): string[] {
  return service
    .catalog()
    .map(({ id }) => id)
    .sort();
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function createPausedRuntime() {
  let releaseStart = () => undefined;
  let markStarted = () => undefined;
  const startGate = new Promise<void>((resolve) => {
    releaseStart = resolve;
  });
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const running = new Set<string>();
  const runtime: NonNullable<ConstructorParameters<typeof PluginService>[2]> = {
    catalog: () => [...running].map((id) => ({ id, clientBundle: "bundle" })),
    invoke: async () => undefined,
    getLogs: () => [],
    clearLogs: () => undefined,
    startPlugin: async (pluginId, _path, canPublish) => {
      markStarted();
      await startGate;
      if (!canPublish()) throw new Error(`Plugin start cancelled: ${pluginId}`);
      running.add(pluginId);
    },
    stopPluginById: async (pluginId) => running.delete(pluginId),
    stopAll: async () => {
      running.clear();
    },
    subscribe: () => () => undefined,
    bindopenKalsSessionHost: () => undefined,
  };
  return { runtime, started, releaseStart };
}

/** A runtime whose plugin process can be made to die, as the OS or a crash would. */
function createCrashableRuntime() {
  const running = new Set<string>();
  const starts: string[] = [];
  let listener: ((pluginId: string, error?: string) => void) | null = null;
  const runtime: NonNullable<ConstructorParameters<typeof PluginService>[2]> = {
    catalog: () => [...running].map((id) => ({ id, clientBundle: "bundle" })),
    invoke: async () => undefined,
    getLogs: () => [],
    clearLogs: () => undefined,
    startPlugin: async (pluginId) => {
      starts.push(pluginId);
      running.add(pluginId);
    },
    stopPluginById: async (pluginId) => running.delete(pluginId),
    stopAll: async () => {
      running.clear();
    },
    subscribe: (next) => {
      listener = next;
      return () => undefined;
    },
    bindopenKalsSessionHost: () => undefined,
  };
  const crash = (pluginId: string) => {
    running.delete(pluginId);
    listener?.(pluginId, `Plugin process exited: ${pluginId}`);
  };
  return { runtime, starts, crash };
}

function createPluginSelectivePausedRuntime(pausedPluginId: string) {
  let releaseStart = () => undefined;
  let markStarted = () => undefined;
  const startGate = new Promise<void>((resolve) => {
    releaseStart = resolve;
  });
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const starts: string[] = [];
  const running = new Set<string>();
  const runtime: NonNullable<ConstructorParameters<typeof PluginService>[2]> = {
    catalog: () => [...running].map((id) => ({ id, clientBundle: "bundle" })),
    invoke: async () => undefined,
    getLogs: () => [],
    clearLogs: () => undefined,
    startPlugin: async (pluginId, _path, canPublish) => {
      starts.push(pluginId);
      if (pluginId === pausedPluginId) {
        markStarted();
        await startGate;
      }
      if (!canPublish()) throw new Error(`Plugin start cancelled: ${pluginId}`);
      running.add(pluginId);
    },
    stopPluginById: async (pluginId) => running.delete(pluginId),
    stopAll: async () => {
      running.clear();
    },
    subscribe: () => () => undefined,
    bindopenKalsSessionHost: () => undefined,
  };
  return { runtime, started, releaseStart, starts };
}

describe("PluginService", () => {
  it("reports a plugin revision only when that directory is the git repository", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "openkals-plugin-home-"));
    roots.push(home);
    const directory = await createPlugin(
      "revved",
      `export default function contribute(plugin: unknown) { void plugin; return () => undefined; }`,
    );
    execFileSync("git", ["init"], { cwd: directory, stdio: "ignore" });
    execFileSync(
      "git",
      [
        "-c",
        "user.email=test@example.com",
        "-c",
        "user.name=Test",
        "commit",
        "--allow-empty",
        "-m",
        "init",
      ],
      { cwd: directory, stdio: "ignore" },
    );
    const parent = await mkdtemp(path.join(tmpdir(), "openkals-plugin-parent-"));
    roots.push(parent);
    execFileSync("git", ["init"], { cwd: parent, stdio: "ignore" });
    execFileSync(
      "git",
      [
        "-c",
        "user.email=test@example.com",
        "-c",
        "user.name=Test",
        "commit",
        "--allow-empty",
        "-m",
        "init",
      ],
      { cwd: parent, stdio: "ignore" },
    );
    const nested = path.join(parent, "plugin");
    await mkdir(nested);
    await writeFile(path.join(nested, "openkals-plugin.json"), JSON.stringify({ id: "nested" }));
    await writeFile(
      path.join(nested, "index.tsx"),
      `export default function contribute(plugin: unknown) { void plugin; return () => undefined; }`,
    );
    const service = createService(home, {
      revved: { source: "directory", path: directory, enabled: false },
      nested: { source: "directory", path: nested, enabled: false },
    });
    const listed = service.listPlugins();
    expect(listed.find((plugin) => plugin.id === "revved")?.revision).toMatch(/^[0-9a-f]{7,40}$/i);
    expect(listed.find((plugin) => plugin.id === "nested")?.revision).toBeUndefined();
  });

  it("records when a plugin finishes loading", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "openkals-plugin-home-"));
    roots.push(home);
    const directory = await createPlugin(
      "timed",
      `export default function contribute(plugin: unknown) { void plugin; return () => undefined; }`,
    );
    const runtime: NonNullable<ConstructorParameters<typeof PluginService>[2]> = {
      catalog: () => [{ id: "timed", clientBundle: "bundle" }],
      invoke: async () => undefined,
      getLogs: () => [],
      clearLogs: () => undefined,
      startPlugin: async () => undefined,
      stopPluginById: async () => true,
      stopAll: async () => undefined,
      subscribe: () => () => undefined,
      bindopenKalsSessionHost: () => undefined,
    };
    const service = createService(
      home,
      { timed: { source: "directory", path: directory } },
      runtime,
    );
    await service.start();
    const loadedAt = service.listPlugins().find((plugin) => plugin.id === "timed")?.loadedAt;
    expect(loadedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}.\d{3}Z$/);
    await service.stopAllPlugins();
  });

  it("marks a plugin packaged when the daemon was given that bundled path", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "openkals-plugin-home-"));
    roots.push(home);
    const directory = await createPlugin(
      "bundled",
      `export default function contribute(plugin: unknown) { void plugin; return () => undefined; }`,
    );
    const previous = process.env.OPENKALS_BUNDLED_PLUGIN_PATHS;
    process.env.OPENKALS_BUNDLED_PLUGIN_PATHS = directory;
    try {
      const service = createService(home, {
        bundled: { source: "directory", path: directory, enabled: false },
      });
      expect(service.listPlugins()).toEqual([
        expect.objectContaining({ id: "bundled", source: "packaged", status: "disabled" }),
      ]);
    } finally {
      if (previous === undefined) delete process.env.OPENKALS_BUNDLED_PLUGIN_PATHS;
      else process.env.OPENKALS_BUNDLED_PLUGIN_PATHS = previous;
    }
  });

  it("reports a declared manifest version and omits a missing one", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "openkals-plugin-home-"));
    roots.push(home);
    const versioned = await createPlugin(
      "versioned",
      `export default function contribute(plugin: unknown) { void plugin; return () => undefined; }`,
    );
    await writeFile(
      path.join(versioned, "openkals-plugin.json"),
      JSON.stringify({ id: "versioned", version: " 1.4.2 " }),
    );
    const plain = await createPlugin(
      "plain",
      `export default function contribute(plugin: unknown) { void plugin; return () => undefined; }`,
    );
    const service = createService(home, {
      plain: { source: "directory", path: plain, enabled: false },
      versioned: { source: "directory", path: versioned, enabled: false },
    });

    const listed = service.listPlugins();
    expect(listed.find((plugin) => plugin.id === "versioned")).toMatchObject({
      status: "disabled",
      version: "1.4.2",
    });
    expect(listed.find((plugin) => plugin.id === "plain")).toEqual({
      id: "plain",
      path: plain,
      enabled: false,
      status: "disabled",
    });
  });

  it("retains logs when disabled and clears them only when removed", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "openkals-plugin-home-"));
    roots.push(home);
    const entries = [
      {
        sequence: 1,
        timestamp: "2026-08-16T12:00:00.000Z",
        stream: "stdout" as const,
        message: "ready",
      },
    ];
    const cleared: string[] = [];
    const runtime: NonNullable<ConstructorParameters<typeof PluginService>[2]> = {
      catalog: () => [],
      invoke: async () => undefined,
      getLogs: () => entries,
      clearLogs: (pluginId) => {
        cleared.push(pluginId);
        entries.length = 0;
      },
      startPlugin: async () => undefined,
      stopPluginById: async () => false,
      stopAll: async () => undefined,
      subscribe: () => () => undefined,
      bindopenKalsSessionHost: () => undefined,
    };
    const service = createService(
      home,
      { example: { source: "directory", path: "/plugins/example", enabled: false } },
      runtime,
    );

    expect(service.getLogs("example")).toEqual(entries);
    await service.disablePlugin("example");
    expect(service.getLogs("example")).toEqual(entries);
    expect(cleared).toEqual([]);

    await service.removePlugin("example");
    expect(cleared).toEqual(["example"]);
    expect(entries).toEqual([]);
  });

  it("publishes each configured plugin after its startup state settles", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "openkals-plugin-home-"));
    roots.push(home);
    const first = await createPlugin(
      "startup-first",
      `export default function contribute(plugin: unknown) { void plugin; return () => undefined; }`,
    );
    const second = await createPlugin(
      "startup-second",
      `export default function contribute(plugin: unknown) { void plugin; return () => undefined; }`,
    );
    const service = createService(home, {
      "startup-first": { source: "directory", path: first },
      "startup-second": { source: "directory", path: second },
    });
    const snapshots: string[][] = [];
    service.subscribe(() => snapshots.push(catalogIds(service)));

    await service.start();

    expect(snapshots).toEqual([["startup-first"], ["startup-first", "startup-second"]]);
    await service.stopAllPlugins();
  }, 20_000);

  it("uses an explicit config key, exposes reload failure, and retries from disk", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "openkals-plugin-home-"));
    roots.push(home);
    const directory = await createPlugin(
      "manifest-default",
      `export default function contribute(plugin: unknown) { void plugin; return () => undefined; }`,
    );
    const store = createStore(home);
    const service = bindTestSessionHost(new PluginService(pino({ level: "silent" }), store));
    await service.start();

    await expect(
      service.installDirectory({ path: directory, id: "work-plugin" }),
    ).resolves.toMatchObject({
      id: "work-plugin",
      status: "running",
    });
    await expect(service.installDirectory({ path: directory, id: "work-plugin" })).rejects.toThrow(
      "choose another ID with --id",
    );

    await writeFile(path.join(directory, "index.tsx"), "export default broken syntax !!!");
    await expect(service.reloadPlugin("work-plugin")).rejects.toThrow();
    expect(service.catalog()).toEqual([]);
    expect(service.listPlugins()).toEqual([
      expect.objectContaining({ id: "work-plugin", status: "failed", error: expect.any(String) }),
    ]);

    await writeFile(
      path.join(directory, "index.tsx"),
      `export default function contribute(plugin: unknown) { void plugin; return () => undefined; }`,
    );
    await expect(service.reloadPlugin("work-plugin")).resolves.toMatchObject({ status: "running" });
    await service.stopAllPlugins();
  }, 20_000);

  it("refuses reload when the plugin guard says a Factory is running", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "openkals-plugin-home-"));
    roots.push(home);
    const stopped: string[] = [];
    const runtime: NonNullable<ConstructorParameters<typeof PluginService>[2]> = {
      catalog: () => [{ id: "software-factory", clientBundle: "bundle" }],
      invoke: async (_pluginId, method) => {
        if (method === "plugin.reload.guard") {
          return {
            ok: false,
            message: "A Factory is running. Stop it or wait until it finishes, then reload.",
          };
        }
        return undefined;
      },
      getLogs: () => [],
      clearLogs: () => undefined,
      startPlugin: async () => undefined,
      stopPluginById: async (pluginId) => {
        stopped.push(pluginId);
        return true;
      },
      stopAll: async () => undefined,
      subscribe: () => () => undefined,
      bindopenKalsSessionHost: () => undefined,
    };
    const service = createService(
      home,
      {
        "software-factory": {
          source: "directory",
          path: "/plugins/software-factory",
          enabled: true,
        },
      },
      runtime,
    );
    await service.start();
    await expect(service.reloadPlugin("software-factory")).rejects.toThrow(
      "A Factory is running. Stop it or wait until it finishes, then reload.",
    );
    expect(stopped).toEqual([]);
    await service.stopAllPlugins();
  });

  it("refuses Factory removal before stopping it or mutating its configuration", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "openkals-plugin-home-"));
    roots.push(home);
    const stopped: string[] = [];
    const runtime: NonNullable<ConstructorParameters<typeof PluginService>[2]> = {
      catalog: () => [{ id: "software-factory", clientBundle: "bundle" }],
      invoke: async (_pluginId, method) => {
        if (method === "plugin.reload.guard") {
          return { ok: false, message: "A Factory is running." };
        }
        return undefined;
      },
      getLogs: () => [],
      clearLogs: () => undefined,
      startPlugin: async () => undefined,
      stopPluginById: async (pluginId) => {
        stopped.push(pluginId);
        return true;
      },
      stopAll: async () => undefined,
      subscribe: () => () => undefined,
      bindopenKalsSessionHost: () => undefined,
    };
    const service = createService(
      home,
      {
        "software-factory": {
          source: "directory",
          path: "/plugins/software-factory",
          enabled: true,
        },
      },
      runtime,
    );
    await service.start();

    await expect(service.removePlugin("software-factory")).rejects.toThrow("A Factory is running.");

    expect(stopped).toEqual([]);
    expect(service.listPlugins()).toEqual([
      expect.objectContaining({ id: "software-factory", enabled: true, status: "running" }),
    ]);
    await service.stopAllPlugins();
  });

  it("removes a plugin without a reload guard", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "openkals-plugin-home-"));
    roots.push(home);
    const stopped: string[] = [];
    const runtime: NonNullable<ConstructorParameters<typeof PluginService>[2]> = {
      catalog: () => [{ id: "ordinary", clientBundle: "bundle" }],
      invoke: async () => {
        throw new Error("Plugin ordinary does not contribute RPC plugin.reload.guard");
      },
      getLogs: () => [],
      clearLogs: () => undefined,
      startPlugin: async () => undefined,
      stopPluginById: async (pluginId) => {
        stopped.push(pluginId);
        return true;
      },
      stopAll: async () => undefined,
      subscribe: () => () => undefined,
      bindopenKalsSessionHost: () => undefined,
    };
    const service = createService(
      home,
      { ordinary: { source: "directory", path: "/plugins/ordinary", enabled: true } },
      runtime,
    );
    await service.start();

    await expect(service.removePlugin("ordinary")).resolves.toBeUndefined();

    expect(stopped).toEqual(["ordinary"]);
    expect(service.listPlugins()).toEqual([]);
    await service.stopAllPlugins();
  });

  it("disables and removes a plugin without touching its source directory", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "openkals-plugin-home-"));
    roots.push(home);
    const cleanupFile = path.join(home, "cleanup.txt");
    const directory = await createPlugin(
      "cleanup-plugin",
      `import { writeFileSync } from "node:fs";
export default function contribute(plugin: unknown) {
  void plugin;
  return () => writeFileSync(${JSON.stringify(cleanupFile)}, "cleaned");
}`,
    );
    const store = createStore(home);
    const service = bindTestSessionHost(new PluginService(pino({ level: "silent" }), store));
    await service.start();
    await service.installDirectory({ path: directory });

    await expect(service.disablePlugin("cleanup-plugin")).resolves.toMatchObject({
      status: "disabled",
    });
    expect(await readFile(cleanupFile, "utf8")).toBe("cleaned");
    await service.removePlugin("cleanup-plugin");

    expect(service.listPlugins()).toEqual([]);
    await expect(stat(directory)).resolves.toMatchObject({});
    await service.stopAllPlugins();
  }, 20_000);

  it("detaches every plugin synchronously when the global switch turns off and recovers", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "openkals-plugin-home-"));
    roots.push(home);
    const first = await createPlugin(
      "first",
      `export default function contribute(plugin: unknown) { void plugin; return () => undefined; }`,
    );
    const second = await createPlugin(
      "second",
      `export default function contribute(plugin: unknown) { void plugin; return () => undefined; }`,
    );
    const store = createStore(home);
    const service = bindTestSessionHost(new PluginService(pino({ level: "silent" }), store));
    await service.start();
    await service.installDirectory({ path: first });
    await service.installDirectory({ path: second });

    store.patch({ pluginsEnabled: false });

    expect(service.catalog()).toEqual([]);
    await expect(service.invokePluginRpc("second", "anything", {})).rejects.toThrow(
      "Plugin is not available",
    );
    store.patch({ pluginsEnabled: true });
    await service.reloadPlugin("first");
    expect(service.listPlugins().map(({ id, status }) => ({ id, status }))).toEqual([
      { id: "first", status: "running" },
      { id: "second", status: "running" },
    ]);
    await service.stopAllPlugins();
  }, 20_000);

  it("starts a plugin again when its process dies, and gives up on one that keeps dying", async () => {
    vi.useFakeTimers();
    try {
      const home = await mkdtemp(path.join(tmpdir(), "openkals-plugin-home-"));
      roots.push(home);
      const store = createStore(home, {
        factory: { source: "directory", path: "/plugins/factory", enabled: true },
      });
      const crashable = createCrashableRuntime();
      const service = new PluginService(pino({ level: "silent" }), store, crashable.runtime);
      await service.start();
      expect(crashable.starts).toEqual(["factory"]);

      crashable.crash("factory");
      expect(service.catalog()).toEqual([]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(crashable.starts).toEqual(["factory", "factory"]);
      expect(service.catalog()).toEqual([{ id: "factory", clientBundle: "bundle" }]);

      // Three restarts in ten minutes; the fourth crash stays failed.
      crashable.crash("factory");
      await vi.advanceTimersByTimeAsync(5_000);
      crashable.crash("factory");
      await vi.advanceTimersByTimeAsync(30_000);
      expect(crashable.starts).toHaveLength(4);
      crashable.crash("factory");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(crashable.starts).toHaveLength(4);
      expect(service.catalog()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not restart a plugin that was switched off after it died", async () => {
    vi.useFakeTimers();
    try {
      const home = await mkdtemp(path.join(tmpdir(), "openkals-plugin-home-"));
      roots.push(home);
      const store = createStore(home, {
        factory: { source: "directory", path: "/plugins/factory", enabled: true },
      });
      const crashable = createCrashableRuntime();
      const service = new PluginService(pino({ level: "silent" }), store, crashable.runtime);
      await service.start();
      crashable.crash("factory");
      store.patch({ pluginsEnabled: false });
      await vi.advanceTimersByTimeAsync(2_000);
      expect(crashable.starts).toEqual(["factory"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not publish an in-flight start after a later global disable", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "openkals-plugin-home-"));
    roots.push(home);
    const store = createStore(home, {
      slow: { source: "directory", path: "/plugins/slow", enabled: true },
    });
    store.patch({ pluginsEnabled: false });
    const paused = createPausedRuntime();
    const service = new PluginService(pino({ level: "silent" }), store, paused.runtime);
    await service.start();

    store.patch({ pluginsEnabled: true });
    await paused.started;
    store.patch({ pluginsEnabled: false });
    paused.releaseStart();
    await service.stopAllPlugins();

    expect(service.catalog()).toEqual([]);
    expect(service.listPlugins()).toEqual([
      { id: "slow", path: "/plugins/slow", enabled: true, status: "disabled" },
    ]);
  });

  it("does not publish an in-flight enable after a later plugin disable", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "openkals-plugin-home-"));
    roots.push(home);
    const store = createStore(home, {
      slow: { source: "directory", path: "/plugins/slow", enabled: false },
    });
    const paused = createPausedRuntime();
    const service = new PluginService(pino({ level: "silent" }), store, paused.runtime);
    await service.start();

    const enabling = expect(service.enablePlugin("slow")).rejects.toThrow(
      "Plugin start cancelled: slow",
    );
    await paused.started;
    const disabling = service.disablePlugin("slow");
    paused.releaseStart();

    await enabling;
    await expect(disabling).resolves.toMatchObject({ status: "disabled" });
    expect(service.catalog()).toEqual([]);
  });

  it("keeps a later disable authoritative over an enable waiting behind another plugin", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "openkals-plugin-home-"));
    roots.push(home);
    const store = createStore(home, {
      occupier: { source: "directory", path: "/plugins/occupier", enabled: false },
      slow: { source: "directory", path: "/plugins/slow", enabled: false },
    });
    const paused = createPluginSelectivePausedRuntime("occupier");
    const service = new PluginService(pino({ level: "silent" }), store, paused.runtime);
    await service.start();

    const occupying = service.enablePlugin("occupier");
    await paused.started;
    const enabling = service.enablePlugin("slow");
    const disabling = service.disablePlugin("slow");
    paused.releaseStart();

    await occupying;
    await expect(enabling).resolves.toMatchObject({
      id: "slow",
      enabled: false,
      status: "disabled",
    });
    await expect(disabling).resolves.toMatchObject({
      id: "slow",
      enabled: false,
      status: "disabled",
    });
    expect(paused.starts).toEqual(["occupier"]);
    expect(service.catalog()).toEqual([{ id: "occupier", clientBundle: "bundle" }]);
  });

  it("notifies exactly once after successful and failed configured installs", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "openkals-plugin-home-"));
    roots.push(home);
    const successful = await createPlugin(
      "successful-install",
      `export default function contribute(plugin: unknown) { void plugin; return () => undefined; }`,
    );
    const failed = await createPlugin(
      "failed-install",
      `export default function contribute(plugin: unknown) { void plugin; throw new Error("startup exploded"); }`,
    );
    const service = createService(home);
    const events: string[] = [];
    service.subscribe((pluginId) => events.push(pluginId));
    await service.start();

    await service.installDirectory({ path: successful });
    expect(events).toEqual(["successful-install"]);

    events.length = 0;
    await expect(service.installDirectory({ path: failed })).rejects.toThrow("startup exploded");
    expect(events).toEqual(["failed-install"]);
    await service.stopAllPlugins();
  });

  it("reports invalid manifests, missing entries, and startup failures", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "openkals-plugin-home-"));
    roots.push(home);
    const invalid = await createPlugin("valid-before-corruption", "export default () => () => {};");
    await writeFile(path.join(invalid, "openkals-plugin.json"), JSON.stringify({}));
    const missingEntry = await createPlugin("missing-entry", "export default () => () => {};");
    await rm(path.join(missingEntry, "index.tsx"));
    const startupFailure = await createPlugin(
      "startup-failure",
      `export default function contribute(plugin: unknown) { void plugin; throw new Error("startup exploded"); }`,
    );
    const service = createService(home);
    await service.start();

    await expect(service.installDirectory({ path: invalid })).rejects.toThrow();
    await expect(service.installDirectory({ path: missingEntry })).rejects.toThrow(
      "Plugin entry point is missing",
    );
    await expect(service.installDirectory({ path: startupFailure })).rejects.toThrow(
      "startup exploded",
    );
    expect(service.listPlugins()).toEqual([
      expect.objectContaining({
        id: "missing-entry",
        status: "failed",
        error: expect.stringContaining("Plugin entry point is missing"),
      }),
      expect.objectContaining({
        id: "startup-failure",
        status: "failed",
        error: "startup exploded",
      }),
    ]);
    await service.stopAllPlugins();
  });

  it("contains cleanup errors and invokes server cleanup once per stopped installation", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "openkals-plugin-home-"));
    roots.push(home);
    const cleanupFile = path.join(home, "cleanups.txt");
    const directory = await createPlugin(
      "cleanup-count",
      `import { appendFileSync } from "node:fs";
export default function contribute(plugin: unknown) {
  void plugin;
  return () => {
    appendFileSync(${JSON.stringify(cleanupFile)}, "cleanup\\n");
    throw new Error("cleanup exploded");
  };
}`,
    );
    const service = createService(home);
    await service.start();
    await service.installDirectory({ path: directory });
    await service.reloadPlugin("cleanup-count");
    await service.disablePlugin("cleanup-count");
    await service.enablePlugin("cleanup-count");
    await service.removePlugin("cleanup-count");
    await service.installDirectory({ path: directory });
    await service.stopAllPlugins();

    expect((await readFile(cleanupFile, "utf8")).trim().split("\n")).toHaveLength(4);
  });
});
