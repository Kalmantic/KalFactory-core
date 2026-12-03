import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import path from "node:path";
import type pino from "pino";
import {
  PluginIdSchema,
  type PluginLogEntry,
  type PluginListItem,
  type PluginSource,
} from "@openkals/protocol/messages";
import type { DaemonConfigStore } from "../daemon-config-store.js";
import { resolveDaemonVersion } from "../daemon-version.js";
import { readDeclaredPluginVersion, readPluginManifest } from "./manifest.js";
import { PluginRuntime } from "./runtime.js";
import type { PluginRpcCaller } from "@openkals/plugin/server";

interface PluginRuntimePort {
  catalog(): Array<{ id: string; clientBundle: string }>;
  invoke(
    pluginId: string,
    method: string,
    input: unknown,
    caller?: PluginRpcCaller | null,
  ): Promise<unknown>;
  getLogs(pluginId: string): PluginLogEntry[];
  clearLogs(pluginId: string): void;
  startPlugin(pluginId: string, path: string, canPublish: () => boolean): Promise<void>;
  stopPluginById(pluginId: string): Promise<boolean>;
  stopAll(): Promise<void>;
  subscribe(listener: (pluginId: string, error?: string) => void): () => void;
  bindopenKalsSessionHost(
    sessionHost: Parameters<PluginRuntime["bindopenKalsSessionHost"]>[0],
  ): void;
}

export class PluginService {
  private readonly runtime: PluginRuntimePort;
  private readonly logger: pino.Logger;
  private readonly errors = new Map<string, string>();
  private readonly crashes = new Map<string, number[]>();
  private readonly loadedAt = new Map<string, string>();
  private readonly listeners = new Set<(pluginId: string) => void>();
  private lifecycle = Promise.resolve();
  private globalStartsBlocked = true;
  private started = false;

  constructor(
    logger: pino.Logger,
    private readonly configStore: DaemonConfigStore,
    runtime: PluginRuntimePort = new PluginRuntime(logger),
  ) {
    this.logger = logger.child({ module: "plugin-service" });
    this.runtime = runtime;
    this.runtime.subscribe((pluginId, error) => {
      if (error) this.errors.set(pluginId, error);
      this.notify(pluginId);
      if (error?.startsWith(PLUGIN_EXITED_PREFIX)) this.scheduleCrashRestart(pluginId);
    });
  }

  subscribe(listener: (pluginId: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  bindopenKalsSessionHost(
    sessionHost: Parameters<PluginRuntime["bindopenKalsSessionHost"]>[0],
  ): void {
    this.runtime.bindopenKalsSessionHost(sessionHost);
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    const config = this.configStore.get();
    this.globalStartsBlocked = config.pluginsEnabled !== true;
    if (config.pluginsEnabled === true) {
      for (const [pluginId, source] of Object.entries(config.plugins ?? {})) {
        if (source.enabled === false) continue;
        await this.startConfigured(pluginId);
        this.notify(pluginId);
      }
    }
    this.configStore.onFieldChange("pluginsEnabled", (value) => {
      this.handleGlobalSwitch(value === true);
    });
  }

  listPlugins(): PluginListItem[] {
    const config = this.configStore.get();
    const running = new Set(this.runtime.catalog().map((plugin) => plugin.id));
    return Object.entries(config.plugins ?? {})
      .map(([id, source]) => {
        const enabled = source.enabled !== false;
        if (!enabled || config.pluginsEnabled !== true) {
          return withDeclaredVersion(
            { id, path: source.path, enabled, status: "disabled" },
            this.loadedAt.get(id),
          );
        }
        const error = this.errors.get(id);
        const item: PluginListItem = {
          id,
          path: source.path,
          enabled,
          status: running.has(id) ? "running" : "failed",
        };
        if (error) item.error = error;
        return withDeclaredVersion(item, this.loadedAt.get(id));
      })
      .sort((left, right) => left.id.localeCompare(right.id));
  }

  getLogs(pluginId: string): PluginLogEntry[] {
    this.requireSource(pluginId);
    return this.runtime.getLogs(pluginId);
  }

  catalog(): Array<{ id: string; clientBundle: string }> {
    return this.runtime.catalog();
  }

  async installDirectory(input: { path: string; id?: string }): Promise<PluginListItem> {
    return this.enqueue(async () => {
      const directory = path.resolve(input.path);
      const manifest = await readPluginManifest(directory);
      const pluginId = PluginIdSchema.parse(input.id ?? manifest.id);
      if (this.configStore.get().plugins?.[pluginId]) {
        throw new Error(
          `Plugin ID "${pluginId}" is already configured; choose another ID with --id`,
        );
      }
      const sources = {
        ...this.configStore.get().plugins,
        [pluginId]: { source: "directory" as const, path: directory, enabled: true },
      };
      this.configStore.patch({ plugins: sources });
      if (this.canPublish(pluginId)) await this.startConfigured(pluginId);
      this.notify(pluginId);
      const installed = this.requireItem(pluginId);
      if (installed.status === "failed") {
        throw new Error(installed.error ?? `Plugin failed to start: ${pluginId}`);
      }
      return installed;
    });
  }

  async inspectDirectory(configuredPath: string): Promise<{ id: string }> {
    return readPluginManifest(path.resolve(configuredPath));
  }

  async reloadPlugin(pluginId: string): Promise<PluginListItem> {
    return this.enqueue(async () => {
      const source = this.requireEnabledSource(pluginId);
      if (this.configStore.get().pluginsEnabled !== true) {
        throw new Error("Plugins are globally disabled");
      }
      await assertPluginReloadAllowed(this.runtime, pluginId);
      this.errors.delete(pluginId);
      await this.runtime.stopPluginById(pluginId);
      await this.startExplicit(pluginId, source.path);
      this.notify(pluginId);
      return this.requireItem(pluginId);
    });
  }

  async enablePlugin(pluginId: string): Promise<PluginListItem> {
    const source = this.requireSource(pluginId);
    this.patchSource(pluginId, { ...source, enabled: true });
    this.errors.delete(pluginId);
    return this.enqueue(async () => {
      const current = this.requireSource(pluginId);
      if (current.enabled !== false && this.configStore.get().pluginsEnabled === true) {
        await this.startExplicit(pluginId, current.path);
      }
      this.notify(pluginId);
      return this.requireItem(pluginId);
    });
  }

  async disablePlugin(pluginId: string): Promise<PluginListItem> {
    const source = this.requireSource(pluginId);
    this.patchSource(pluginId, { ...source, enabled: false });
    const stopping = this.runtime.stopPluginById(pluginId);
    return this.enqueue(async () => {
      await stopping;
      this.errors.delete(pluginId);
      this.notify(pluginId);
      return this.requireItem(pluginId);
    });
  }

  async removePlugin(pluginId: string): Promise<void> {
    this.requireSource(pluginId);
    await assertPluginReloadAllowed(this.runtime, pluginId);
    const stopping = this.runtime.stopPluginById(pluginId);
    const sources = { ...this.configStore.get().plugins };
    delete sources[pluginId];
    this.configStore.patch({ plugins: sources });
    await this.enqueue(async () => {
      await stopping;
      this.runtime.clearLogs(pluginId);
      this.errors.delete(pluginId);
      this.notify(pluginId);
    });
  }

  invokePluginRpc(
    pluginId: string,
    method: string,
    input: unknown,
    caller: PluginRpcCaller | null = null,
  ): Promise<unknown> {
    return this.runtime.invoke(pluginId, method, input, caller);
  }

  async stopAllPlugins(): Promise<void> {
    this.globalStartsBlocked = true;
    const stopping = this.runtime.stopAll();
    await this.enqueue(async () => {
      await stopping;
      await this.runtime.stopAll();
    });
  }

  private handleGlobalSwitch(enabled: boolean): void {
    if (!enabled) {
      this.globalStartsBlocked = true;
      const stopping = this.runtime.stopAll();
      for (const id of Object.keys(this.configStore.get().plugins ?? {})) this.notify(id);
      void this.enqueue(async () => {
        await stopping;
      }).catch((error) => this.logger.error({ err: error }, "Failed to disable plugins"));
      return;
    }
    void this.enqueue(async () => {
      this.globalStartsBlocked = false;
      for (const [pluginId, source] of Object.entries(this.configStore.get().plugins ?? {})) {
        if (source.enabled !== false) await this.startConfigured(pluginId);
        this.notify(pluginId);
      }
    }).catch((error) => this.logger.error({ err: error }, "Failed to enable plugins"));
  }

  /**
   * A plugin whose process dies (a crash, or the OS ending it under memory pressure) used to
   * stay "failed" until someone reloaded it, and everything it serves (the Factory) stopped.
   * It is started again after a short wait, a few times; a plugin that keeps dying stays
   * failed with its error, so a crash loop never spins.
   */
  private scheduleCrashRestart(pluginId: string): void {
    const now = Date.now();
    const recent = (this.crashes.get(pluginId) ?? []).filter(
      (at) => now - at < PLUGIN_CRASH_WINDOW_MS,
    );
    if (recent.length >= PLUGIN_CRASH_RESTART_DELAYS_MS.length) {
      this.logger.error(
        { pluginId, crashes: recent.length },
        "Plugin keeps exiting; not restarting",
      );
      return;
    }
    const delay = PLUGIN_CRASH_RESTART_DELAYS_MS[recent.length]!;
    this.crashes.set(pluginId, [...recent, now]);
    this.logger.warn({ pluginId, delayMs: delay }, "Restarting plugin after it exited");
    const timer = setTimeout(() => {
      void this.enqueue(async () => {
        if (this.runtime.catalog().some((plugin) => plugin.id === pluginId)) return;
        await this.startConfigured(pluginId);
        this.notify(pluginId);
      }).catch((error) => this.logger.error({ err: error, pluginId }, "Plugin restart failed"));
    }, delay);
    (timer as { unref?: () => void }).unref?.();
  }

  private async startConfigured(pluginId: string): Promise<void> {
    const source = this.configStore.get().plugins?.[pluginId];
    if (!source || source.enabled === false || !this.canPublish(pluginId)) return;
    this.errors.delete(pluginId);
    try {
      await this.runtime.startPlugin(pluginId, source.path, () => this.canPublish(pluginId));
      this.rememberLoad(pluginId);
    } catch (error) {
      if (this.canPublish(pluginId)) this.recordFailure(pluginId, error);
    }
  }

  private async startExplicit(pluginId: string, sourcePath: string): Promise<void> {
    try {
      await this.runtime.startPlugin(pluginId, sourcePath, () => this.canPublish(pluginId));
      this.rememberLoad(pluginId);
    } catch (error) {
      if (this.canPublish(pluginId)) {
        this.recordFailure(pluginId, error);
        this.notify(pluginId);
      }
      throw error;
    }
  }

  private canPublish(pluginId: string): boolean {
    const config = this.configStore.get();
    return (
      !this.globalStartsBlocked &&
      config.pluginsEnabled === true &&
      config.plugins?.[pluginId]?.enabled !== false &&
      config.plugins?.[pluginId] !== undefined
    );
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.lifecycle.then(operation, operation);
    this.lifecycle = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private recordFailure(pluginId: string, error: unknown): void {
    this.errors.set(pluginId, error instanceof Error ? error.message : String(error));
    this.rememberLoad(pluginId);
  }

  private rememberLoad(pluginId: string): void {
    this.loadedAt.set(pluginId, new Date().toISOString());
  }

  private requireSource(pluginId: string): PluginSource {
    PluginIdSchema.parse(pluginId);
    const source = this.configStore.get().plugins?.[pluginId];
    if (!source) throw new Error(`Plugin is not configured: ${pluginId}`);
    return source;
  }

  private requireEnabledSource(pluginId: string): PluginSource {
    const source = this.requireSource(pluginId);
    if (source.enabled === false) throw new Error(`Plugin is disabled: ${pluginId}`);
    return source;
  }

  private patchSource(pluginId: string, source: PluginSource): void {
    this.configStore.patch({
      plugins: { ...this.configStore.get().plugins, [pluginId]: source },
    });
  }

  private requireItem(pluginId: string): PluginListItem {
    const item = this.listPlugins().find((plugin) => plugin.id === pluginId);
    if (!item) throw new Error(`Plugin is not configured: ${pluginId}`);
    return item;
  }

  private notify(pluginId: string): void {
    for (const listener of this.listeners) listener(pluginId);
  }
}

function withDeclaredVersion(item: PluginListItem, loadedAt?: string): PluginListItem {
  const version = readDeclaredPluginVersion(item.path);
  const source = packagedPluginSource(item.path);
  const revision = pluginRevision(item.path, source === "packaged");
  return {
    ...item,
    ...(version ? { version } : {}),
    ...(source ? { source } : {}),
    ...(loadedAt ? { loadedAt } : {}),
    ...(revision ? { revision } : {}),
  };
}

const revisionCache = new Map<string, string | undefined>();

function pluginRevision(pluginPath: string, packaged: boolean): string | undefined {
  const key = `${packaged ? "packaged" : "git"}:${path.resolve(pluginPath)}`;
  if (revisionCache.has(key)) return revisionCache.get(key);
  const revision = packaged ? packagedAppRevision() : localGitRevision(pluginPath);
  revisionCache.set(key, revision);
  return revision;
}

function packagedAppRevision(): string | undefined {
  try {
    const version = resolveDaemonVersion().trim();
    return version.length > 0 ? version : undefined;
  } catch {
    return undefined;
  }
}

function localGitRevision(pluginPath: string): string | undefined {
  try {
    const toplevel = execFileSync("git", ["-C", pluginPath, "rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      timeout: 1000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (!sameDirectory(toplevel, pluginPath)) return undefined;
    const revision = execFileSync("git", ["-C", pluginPath, "rev-parse", "--short", "HEAD"], {
      encoding: "utf8",
      timeout: 1000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return /^[0-9a-f]{7,40}$/i.test(revision) ? revision : undefined;
  } catch {
    return undefined;
  }
}

function sameDirectory(left: string, right: string): boolean {
  try {
    return realpathSync(left) === realpathSync(right);
  } catch {
    return path.resolve(left) === path.resolve(right);
  }
}

function packagedPluginSource(pluginPath: string): "packaged" | undefined {
  const bundled = process.env.OPENKALS_BUNDLED_PLUGIN_PATHS;
  if (!bundled) return undefined;
  const plugin = path.resolve(pluginPath);
  const match = bundled
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .some((entry) => path.resolve(entry) === plugin);
  return match ? "packaged" : undefined;
}

const PLUGIN_RELOAD_GUARD = "plugin.reload.guard";
const PLUGIN_EXITED_PREFIX = "Plugin process exited";
const PLUGIN_CRASH_RESTART_DELAYS_MS = [1_000, 5_000, 30_000] as const;
const PLUGIN_CRASH_WINDOW_MS = 10 * 60_000;

async function assertPluginReloadAllowed(
  runtime: PluginRuntimePort,
  pluginId: string,
): Promise<void> {
  let result: unknown;
  try {
    result = await runtime.invoke(pluginId, PLUGIN_RELOAD_GUARD, {});
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.includes(`does not contribute RPC ${PLUGIN_RELOAD_GUARD}`) ||
        error.message.includes("Plugin is not available"))
    ) {
      return;
    }
    throw error;
  }
  if (!isReloadGuardResult(result) || result.ok) {
    return;
  }
  throw new Error(
    result.message ?? "A Factory is running. Stop it or wait until it finishes, then reload.",
  );
}

function isReloadGuardResult(value: unknown): value is { ok: boolean; message: string | null } {
  if (value === null || typeof value !== "object") {
    return false;
  }
  if (!("ok" in value) || typeof value.ok !== "boolean") {
    return false;
  }
  if (!("message" in value)) {
    return false;
  }
  return value.message === null || typeof value.message === "string";
}
