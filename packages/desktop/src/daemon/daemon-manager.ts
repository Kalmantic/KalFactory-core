import { execFile, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { app, ipcMain, Notification, powerMonitor } from "electron";
import log from "electron-log/main";
import { resolveopenKalsHome, spawnProcess } from "@openkals/server";
import {
  BUNDLED_FACTORY_PLUGIN_ID,
  findFactoryPluginListItem,
  isFactoryPluginReady,
  planRunningDaemonFactoryPlugin,
  resolveBundledFactoryPluginPath,
  resolveBundledProfilerPluginPath,
  resolveCheckoutFactoryPluginPath,
  seedBundledFactoryPlugin,
  type FactoryPluginListItem,
} from "./bundled-factory-plugin.js";
import { bundledOpenWikiEnvOverlay } from "./bundled-openwiki.js";
import { bundledReaEnvOverlay } from "./bundled-rea.js";
import { resolveBundledLinearPluginPath } from "./bundled-linear-plugin.js";
import {
  copyAttachmentFileToManagedStorage,
  deleteManagedAttachmentFile,
  garbageCollectManagedAttachmentFiles,
  readManagedFileBase64,
  writeAttachmentBase64,
  writeAttachmentBytes,
} from "../features/attachments.js";
import {
  checkForAppUpdate,
  downloadAndInstallUpdate,
  type AppUpdateCheckIntent,
  type AppReleaseChannel,
} from "../features/auto-updater.js";
import {
  getBundledCliShimPath,
  getCliInstallStatus,
  installCli,
} from "../integrations/cli-install/index.js";
import {
  openLocalTransportSession,
  LocalTransportTargetSchema,
  sendLocalTransportMessage,
  closeLocalTransportSession,
} from "./local-transport.js";
import {
  createNodeEntrypointInvocation,
  resolveDaemonRunnerEntrypoint,
  resolveNodeExecPath,
} from "./runtime-paths.js";
import { runExternalCliJsonCommand, runExternalCliTextCommand } from "./cli/external.js";
import { patchDesktopMedicConfig, readDesktopMedicState } from "../medic/medic-process.js";
import {
  createDaemonWatchdog,
  type DaemonHealth,
  type DaemonRestartKind,
} from "./daemon-watchdog.js";
import { createCloneHandlers } from "../clone/commands.js";
import { createPaneHandlers } from "../clone/pane-commands.js";
import { createStudioHandlers } from "../studio/commands.js";
import { createIntakeHandlers } from "../intake/commands.js";
import {
  createDesktopSettingsCommandHandlers,
  type DesktopCommandHandler,
} from "../settings/desktop-settings-commands.js";
import type { DesktopSettings } from "../settings/desktop-settings.js";
import { getDesktopSettingsStore } from "../settings/desktop-settings-electron.js";
import {
  onPackagedAccountSessionChanged,
  resolvePackagedAccountService,
} from "../account/create-packaged-account.js";
import {
  createDaemonOwnerConnection,
  createDaemonOwnerSync,
} from "../account/daemon-owner-sync.js";
import { openFactoryFirebasePublicConfiguration } from "../account/firebase-public-configuration.js";
import { getDesktopDistribution } from "../distribution.js";
import { createDesktopAccountCommandHandlers } from "../account/desktop-account-commands.js";
import { createFirestoreHostClaimPublisher } from "../account/host-claim-firestore.js";
import { resolvePackagedAnalytics } from "../analytics/create-packaged-analytics.js";
import { createDesktopAnalyticsCommandHandlers } from "../analytics/desktop-analytics-commands.js";
import { isRunningUnderARM64Translation } from "../system/arm64-translation.js";
import { getDesktopAppLogs } from "../diagnostics/app-logs.js";
import {
  deleteLegacySkillSelection,
  readLegacySkillSelection,
} from "../integrations/legacy-skill-selection.js";
import { tailFile } from "../diagnostics/tail-file.js";

const DAEMON_LOG_FILENAME = "daemon.log";
const STARTUP_POLL_INTERVAL_MS = 200;
const STARTUP_POLL_MAX_ATTEMPTS = 150;
const FACTORY_PLUGIN_POLL_MAX_ATTEMPTS = 150;
const DETACHED_STARTUP_GRACE_MS = 1200;

type DesktopDaemonState = "starting" | "running" | "stopped" | "errored";
const DESKTOP_DAEMON_STOP_REASON_VALUES = [
  "manual_ipc",
  "settings",
  "host_remove",
  "quit",
  "app_update",
  "version_mismatch",
  "restart",
] as const;
export type DesktopDaemonStopReason = (typeof DESKTOP_DAEMON_STOP_REASON_VALUES)[number];

const DESKTOP_DAEMON_STOP_REASONS = new Set<string>(DESKTOP_DAEMON_STOP_REASON_VALUES);
const DEFAULT_DESKTOP_DAEMON_STOP_REASON: DesktopDaemonStopReason = "manual_ipc";

export interface DesktopDaemonStatus {
  serverId: string;
  status: DesktopDaemonState;
  listen: string | null;
  hostname: string | null;
  pid: number | null;
  home: string;
  version: string | null;
  desktopManaged: boolean;
  error: string | null;
  os?: string | null;
  arch?: string | null;
  appVersion?: string | null;
  electronVersion?: string | null;
}

interface DesktopDaemonLogs {
  logPath: string;
  contents: string;
}

function parseReleaseChannel(
  args: Record<string, unknown> | undefined,
): AppReleaseChannel | undefined {
  if (args?.releaseChannel === "beta") {
    return "beta";
  }
  if (args?.releaseChannel === "stable") {
    return "stable";
  }
  return undefined;
}

function parseAppUpdateCheckIntent(
  args: Record<string, unknown> | undefined,
): AppUpdateCheckIntent {
  return args?.intent === "manual" ? "manual" : "automatic";
}

function parseDesktopDaemonStopReason(
  args: Record<string, unknown> | undefined,
): DesktopDaemonStopReason {
  const reason = args?.reason;
  if (typeof reason === "string" && DESKTOP_DAEMON_STOP_REASONS.has(reason)) {
    return reason as DesktopDaemonStopReason;
  }
  return DEFAULT_DESKTOP_DAEMON_STOP_REASON;
}

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

function getopenKalsHome(): string {
  return resolveopenKalsHome(process.env);
}

function logFilePath(): string {
  return path.join(getopenKalsHome(), DAEMON_LOG_FILENAME);
}

export function isDesktopManagedDaemonRunningSync(): boolean {
  try {
    const raw = readFileSync(path.join(getopenKalsHome(), "openkals.pid"), "utf-8");
    const lock = JSON.parse(raw) as { pid?: unknown; desktopManaged?: unknown };
    if (lock.desktopManaged !== true) return false;
    if (typeof lock.pid !== "number" || !Number.isInteger(lock.pid)) return false;
    return isProcessRunning(lock.pid);
  } catch {
    return false;
  }
}

function summarizeDesktopDaemonStatus(status: DesktopDaemonStatus): Record<string, unknown> {
  return {
    status: status.status,
    pid: status.pid,
    listen: status.listen,
    serverId: status.serverId || null,
    version: status.version,
    desktopManaged: status.desktopManaged,
    error: status.error,
    os: status.os ?? null,
    arch: status.arch ?? null,
    appVersion: status.appVersion ?? null,
    electronVersion: status.electronVersion ?? null,
  };
}

function desktopMachineFacts(): Pick<
  DesktopDaemonStatus,
  "os" | "arch" | "appVersion" | "electronVersion"
> {
  return {
    os: process.platform,
    arch: process.arch,
    appVersion: resolveDesktopAppVersion(),
    electronVersion: process.versions.electron ?? null,
  };
}

const DESKTOP_DAEMON_STOP_CLI_ARGS = [
  "daemon",
  "stop",
  "--json",
  "--timeout",
  "5",
  "--force",
  "--kill-timeout",
  "5",
];

async function runDesktopDaemonStopViaCli({
  reason,
  statusBefore,
  resolveStatusAfter = false,
}: {
  reason: DesktopDaemonStopReason;
  statusBefore?: DesktopDaemonStatus | null;
  resolveStatusAfter?: boolean;
}): Promise<{
  cliResult: unknown;
  statusAfter: DesktopDaemonStatus | null;
}> {
  logDesktopDaemonLifecycle("desktop daemon stop requested", {
    reason,
    statusBefore: statusBefore ? summarizeDesktopDaemonStatus(statusBefore) : null,
  });

  const cliResult = await runExternalCliJsonCommand(DESKTOP_DAEMON_STOP_CLI_ARGS);
  const statusAfter = resolveStatusAfter ? await resolveDesktopDaemonStatus() : null;

  logDesktopDaemonLifecycle("desktop daemon stop completed", {
    reason,
    cliResult,
    statusAfter: statusAfter ? summarizeDesktopDaemonStatus(statusAfter) : null,
  });

  return { cliResult, statusAfter };
}

export async function stopDesktopDaemonViaCli(
  reason: DesktopDaemonStopReason = DEFAULT_DESKTOP_DAEMON_STOP_REASON,
): Promise<void> {
  await runDesktopDaemonStopViaCli({ reason });
}

function isProcessRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (typeof err === "object" && err !== null && "code" in err && err.code === "EPERM") {
      return true;
    }
    return false;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function logDesktopDaemonLifecycle(message: string, details?: Record<string, unknown>): void {
  log.info("[desktop daemon]", message, {
    pid: process.pid,
    ...details,
  });
}

function resolveDesktopAppVersion(): string {
  if (app.isPackaged) {
    return app.getVersion();
  }

  try {
    const packageJsonPath = path.join(__dirname, "..", "..", "package.json");
    const pkg = JSON.parse(readFileSync(packageJsonPath, "utf-8")) as {
      version?: unknown;
    };
    if (typeof pkg.version === "string" && pkg.version.trim().length > 0) {
      return pkg.version.trim();
    }
  } catch {
    // Fall back to Electron's default version if the package metadata is unavailable.
  }

  return app.getVersion();
}

// ---------------------------------------------------------------------------
// Daemon lifecycle
// ---------------------------------------------------------------------------

export async function resolveDesktopDaemonStatus(): Promise<DesktopDaemonStatus> {
  const home = getopenKalsHome();

  try {
    const payload = (await runExternalCliJsonCommand(["daemon", "status", "--json"])) as Record<
      string,
      unknown
    >;
    const localDaemon = typeof payload.localDaemon === "string" ? payload.localDaemon : "stopped";
    const connectedDaemon =
      typeof payload.connectedDaemon === "string" ? payload.connectedDaemon : "not_probed";
    const hasRunningLocalProcess = localDaemon === "running";
    const hasLocalProcess = hasRunningLocalProcess || localDaemon === "unresponsive";
    const desktopManaged = payload.desktopManaged === true;
    const apiReachable = connectedDaemon === "reachable";
    let status: DesktopDaemonState = "stopped";
    if (apiReachable || hasRunningLocalProcess) {
      status = "running";
    } else if (localDaemon === "unresponsive") {
      status = "errored";
    }

    return {
      serverId: typeof payload.serverId === "string" ? payload.serverId : "",
      status,
      listen: typeof payload.listen === "string" ? payload.listen : null,
      hostname:
        status === "running" && typeof payload.hostname === "string" ? payload.hostname : null,
      pid: hasLocalProcess && typeof payload.pid === "number" ? payload.pid : null,
      home,
      version: typeof payload.daemonVersion === "string" ? payload.daemonVersion : null,
      desktopManaged,
      error: null,
      ...desktopMachineFacts(),
    };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logDesktopDaemonLifecycle("resolveStatus CLI command failed", { error: errorMessage });
    return {
      serverId: "",
      status: "stopped",
      listen: null,
      hostname: null,
      pid: null,
      home,
      version: null,
      desktopManaged: false,
      error: errorMessage,
      ...desktopMachineFacts(),
    };
  }
}

function normalizeVersion(version: string | null): string | null {
  const trimmed = version?.trim();
  if (!trimmed) return null;
  return trimmed.replace(/^v/i, "");
}

function shouldRestartForVersion(current: DesktopDaemonStatus): boolean {
  if (!current.desktopManaged) return false;
  const appVersion = normalizeVersion(resolveDesktopAppVersion());
  const daemonVersion = normalizeVersion(current.version);
  return Boolean(appVersion && daemonVersion && appVersion !== daemonVersion);
}

function assertBuiltInDaemonManagementEnabled(settings: DesktopSettings): void {
  if (!settings.daemon.manageBuiltInDaemon) {
    throw new Error("Built-in daemon management is disabled.");
  }
}

function buildStartupFailureError(result: {
  code: number | null;
  signal: string | null;
  error?: Error;
}): Error {
  const reason = result.error
    ? result.error.message
    : `exit code ${result.code ?? "unknown"}${result.signal ? ` (${result.signal})` : ""}`;
  const parts = [`Daemon failed to start: ${reason}`];
  const logs = tailFile(logFilePath(), 15);
  if (logs) parts.push(`Recent logs (${logFilePath()}):\n${logs}`);
  return new Error(parts.join("\n\n"));
}

async function pollForRunningDaemon(): Promise<DesktopDaemonStatus> {
  async function poll(attempt: number): Promise<DesktopDaemonStatus> {
    if (attempt >= STARTUP_POLL_MAX_ATTEMPTS) return resolveDesktopDaemonStatus();
    const status = await resolveDesktopDaemonStatus();
    if (attempt === 0 || attempt === STARTUP_POLL_MAX_ATTEMPTS - 1 || attempt % 10 === 9) {
      logDesktopDaemonLifecycle("polling daemon status after detached start", {
        attempt: attempt + 1,
        status: status.status,
        pid: status.pid,
        listen: status.listen,
        serverId: status.serverId || null,
      });
    }
    if (status.status === "running" && status.serverId && status.listen) return status;
    await sleep(STARTUP_POLL_INTERVAL_MS);
    return poll(attempt + 1);
  }
  return poll(0);
}

/** The daemon verifies people's Firebase ID tokens against the account project. */
function firebaseProjectEnv(): { OPENKALS_FIREBASE_PROJECT_ID?: string } {
  if (!getDesktopDistribution().officialAccount) return {};
  return { OPENKALS_FIREBASE_PROJECT_ID: openFactoryFirebasePublicConfiguration.projectId };
}

const daemonOwnerConnection = createDaemonOwnerConnection({
  readStatus: resolveDesktopDaemonStatus,
  initialPassword: process.env.OPENKALS_PASSWORD?.trim(),
});

const daemonOwnerSync = createDaemonOwnerSync({
  send: (owner) => daemonOwnerConnection.send(owner),
  async restoreAccount() {
    await resolvePackagedAccountService().snapshot();
  },
  log: logDesktopDaemonLifecycle,
});

function bundledPluginPathEnv(): { OPENKALS_BUNDLED_PLUGIN_PATHS?: string } {
  if (!app.isPackaged) return {};
  const resourcesPath = process.resourcesPath;
  if (typeof resourcesPath !== "string" || resourcesPath.length === 0) return {};
  const paths = [
    resolveBundledFactoryPluginPath(resourcesPath),
    resolveBundledProfilerPluginPath(resourcesPath),
    resolveBundledLinearPluginPath(resourcesPath),
  ].filter((pluginPath) => existsSync(path.join(pluginPath, "openkals-plugin.json")));
  if (paths.length === 0) return {};
  return { OPENKALS_BUNDLED_PLUGIN_PATHS: paths.join(path.delimiter) };
}

function resolveFactoryPluginPath(): string | null {
  let bundledPath = "";
  if (app.isPackaged) {
    const resourcesPath = process.resourcesPath;
    if (typeof resourcesPath === "string" && resourcesPath.length > 0) {
      bundledPath = resolveBundledFactoryPluginPath(resourcesPath);
    }
  } else {
    bundledPath = resolveCheckoutFactoryPluginPath(app.getAppPath());
  }
  if (!bundledPath) {
    return null;
  }
  if (!existsSync(path.join(bundledPath, "openkals-plugin.json"))) {
    return null;
  }
  return bundledPath;
}

function seedSoftwareFactoryPlugin(): boolean {
  try {
    const seeded = seedBundledFactoryPlugin({
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      openkalsHome: getopenKalsHome(),
      checkoutPluginPath: resolveCheckoutFactoryPluginPath(app.getAppPath()),
    });
    if (seeded) {
      logDesktopDaemonLifecycle("seeded KalFactory plugin");
    }
    return seeded;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logDesktopDaemonLifecycle("failed to seed KalFactory plugin", {
      error: errorMessage,
    });
    return false;
  }
}

function factoryPluginHostArgs(listen: string): string[] {
  return ["--json", "--host", listen];
}

async function listFactoryPluginOnDaemon(listen: string) {
  return findFactoryPluginListItem(
    await runExternalCliJsonCommand(["plugin", "ls", ...factoryPluginHostArgs(listen)]),
  );
}

async function applyFactoryPluginToRunningDaemon(listen: string): Promise<void> {
  const bundledPath = resolveFactoryPluginPath();
  const plan = planRunningDaemonFactoryPlugin({
    bundledPath: bundledPath ?? "",
    bundledPresent: bundledPath !== null,
    running: bundledPath ? ((await listFactoryPluginOnDaemon(listen)) ?? null) : null,
  });
  if (plan.action === "none") {
    return;
  }

  logDesktopDaemonLifecycle("applying KalFactory plugin to running daemon", {
    action: plan.action,
    path: plan.path,
  });
  if (plan.action === "replace") {
    await runExternalCliJsonCommand([
      "plugin",
      "remove",
      BUNDLED_FACTORY_PLUGIN_ID,
      ...factoryPluginHostArgs(listen),
    ]);
  }
  await runExternalCliJsonCommand([
    "plugin",
    "install",
    plan.path,
    "--id",
    BUNDLED_FACTORY_PLUGIN_ID,
    ...factoryPluginHostArgs(listen),
  ]);
}

async function waitForFactoryPluginReady(listen: string): Promise<void> {
  if (!resolveFactoryPluginPath()) {
    return;
  }

  async function poll(attempt: number): Promise<void> {
    let factory: FactoryPluginListItem | null = null;
    let listError: string | null = null;
    try {
      factory = await listFactoryPluginOnDaemon(listen);
    } catch (error) {
      listError = error instanceof Error ? error.message : String(error);
    }
    if (isFactoryPluginReady(factory)) {
      return;
    }
    if (attempt >= FACTORY_PLUGIN_POLL_MAX_ATTEMPTS - 1) {
      throw new Error(
        factory?.error
          ? `KalFactory failed to start: ${factory.error}`
          : (listError ?? "KalFactory did not become ready after the desktop daemon started."),
      );
    }
    await sleep(STARTUP_POLL_INTERVAL_MS);
    return poll(attempt + 1);
  }

  return poll(0);
}

async function ensureFactoryPluginOnDaemon(listen: string | null): Promise<void> {
  if (!listen) {
    return;
  }
  await applyFactoryPluginToRunningDaemon(listen);
  await waitForFactoryPluginReady(listen);
}

async function stopRunningDaemonIfStale(input: { current: DesktopDaemonStatus }): Promise<boolean> {
  if (input.current.status !== "running") {
    return false;
  }

  if (!shouldRestartForVersion(input.current)) {
    return true;
  }

  logDesktopDaemonLifecycle("daemon version mismatch, restarting", {
    appVersion: normalizeVersion(resolveDesktopAppVersion()),
    daemonVersion: normalizeVersion(input.current.version),
  });
  await stopDesktopDaemon("version_mismatch");
  return false;
}

// App launch and the watchdog can both ask for a start; they share one.
let startInFlight: Promise<DesktopDaemonStatus> | null = null;
function startDaemon(): Promise<DesktopDaemonStatus> {
  startInFlight ??= startDaemonNow().finally(() => {
    startInFlight = null;
  });
  return startInFlight;
}

async function startDaemonNow(): Promise<DesktopDaemonStatus> {
  assertBuiltInDaemonManagementEnabled(await getDesktopSettingsStore().get());

  const current = await resolveDesktopDaemonStatus();
  logDesktopDaemonLifecycle("initial status check before start", {
    status: current.status,
    pid: current.pid,
    listen: current.listen,
    serverId: current.serverId || null,
    error: current.error,
    desktopManaged: current.desktopManaged,
  });
  seedSoftwareFactoryPlugin();
  const keepRunningDaemon = await stopRunningDaemonIfStale({
    current,
  });
  if (keepRunningDaemon) {
    await ensureFactoryPluginOnDaemon(current.listen);
    daemonOwnerSync.daemonReady();
    return current;
  }

  const daemonRunner = resolveDaemonRunnerEntrypoint();
  const reclaimStalePidLock =
    current.status === "errored" && current.desktopManaged && current.error === null;
  const invocation = createNodeEntrypointInvocation({
    entrypoint: daemonRunner,
    argvMode: "node-script",
    args: reclaimStalePidLock ? ["--reclaim-stale-pid-lock"] : [],
    baseEnv: process.env,
  });

  logDesktopDaemonLifecycle("starting detached daemon", {
    appIsPackaged: app.isPackaged,
    daemonRunnerEntry: daemonRunner.entryPath,
    daemonRunnerExecArgv: daemonRunner.execArgv,
    command: invocation.command,
    args: invocation.args,
    electronRunAsNode: invocation.env.ELECTRON_RUN_AS_NODE ?? null,
    parentExecPath: process.execPath,
    parentElectronRunAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null,
    electronVersion: process.versions.electron ?? null,
    nodeVersion: process.versions.node,
    platform: process.platform,
    arch: process.arch,
  });

  const child: ChildProcess = spawnProcess(invocation.command, invocation.args, {
    detached: true,
    envMode: "internal",
    env: invocation.env,
    envOverlay: {
      OPENKALS_HOME: getopenKalsHome(),
      OPENKALS_DESKTOP_MANAGED: "1",
      OPENKALS_CLI: getBundledCliShimPath(),
      OPENKALS_WEB_UI_ENABLED: "false",
      ...firebaseProjectEnv(),
      ...bundledPluginPathEnv(),
      ...bundledOpenWikiEnvOverlay(process.resourcesPath, process.execPath),
      ...bundledReaEnvOverlay({
        resourcesPath: process.resourcesPath,
        nodeExecPath: resolveNodeExecPath(),
        platform: process.platform,
        arch: process.arch,
      }),
    },
    stdio: ["ignore", "ignore", "ignore"],
  });

  logDesktopDaemonLifecycle("detached spawn returned", {
    childPid: child.pid ?? null,
    spawnfile: child.spawnfile,
    spawnargs: child.spawnargs,
  });

  child.unref();

  type GraceResult =
    | { exitedEarly: false }
    | { exitedEarly: true; code: number | null; signal: string | null; error?: Error };

  const result = await new Promise<GraceResult>((resolve) => {
    let settled = false;
    const finish = (value: GraceResult) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    const timer = setTimeout(() => finish({ exitedEarly: false }), DETACHED_STARTUP_GRACE_MS);

    child.once("error", (error) => {
      clearTimeout(timer);
      finish({ exitedEarly: true, code: null, signal: null, error });
    });
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      finish({ exitedEarly: true, code, signal });
    });
  });

  logDesktopDaemonLifecycle("detached startup grace period completed", {
    childPid: child.pid ?? null,
    exitedEarly: result.exitedEarly,
    ...(result.exitedEarly
      ? {
          exitCode: result.code,
          signal: result.signal,
          error: result.error?.message ?? null,
        }
      : {}),
  });

  if (result.exitedEarly) {
    throw buildStartupFailureError(result);
  }

  const started = await pollForRunningDaemon();
  await ensureFactoryPluginOnDaemon(started.listen);
  daemonOwnerSync.daemonReady();
  return started;
}

export async function stopDesktopDaemon(
  reason: DesktopDaemonStopReason = DEFAULT_DESKTOP_DAEMON_STOP_REASON,
): Promise<DesktopDaemonStatus> {
  const status = await resolveDesktopDaemonStatus();
  if (status.status !== "running") {
    logDesktopDaemonLifecycle("desktop daemon stop skipped", {
      reason,
      statusBefore: summarizeDesktopDaemonStatus(status),
    });
    return status;
  }

  const { statusAfter } = await runDesktopDaemonStopViaCli({
    reason,
    statusBefore: status,
    resolveStatusAfter: true,
  });
  return statusAfter ?? (await resolveDesktopDaemonStatus());
}

async function restartDaemon(): Promise<DesktopDaemonStatus> {
  assertBuiltInDaemonManagementEnabled(await getDesktopSettingsStore().get());
  await stopDesktopDaemon("restart");
  return startDaemon();
}

function getDaemonLogs(): DesktopDaemonLogs {
  const logPath = logFilePath();
  return {
    logPath,
    contents: tailFile(logPath, 100),
  };
}

async function getCliDaemonStatus(): Promise<string> {
  return await runExternalCliTextCommand(["daemon", "status"]);
}

async function getLocalDaemonVersion(): Promise<{ version: string | null; error: string | null }> {
  const status = await resolveDesktopDaemonStatus();
  if (status.status !== "running") {
    return { version: null, error: "Daemon is not running." };
  }
  return {
    version: status.version,
    error: status.version ? null : "Running daemon did not report a version.",
  };
}

async function resolveRequestedReleaseChannel(
  args: Record<string, unknown> | undefined,
): Promise<AppReleaseChannel> {
  return parseReleaseChannel(args) ?? (await getDesktopSettingsStore().get()).releaseChannel;
}

// ---------------------------------------------------------------------------
// Watchdog
// ---------------------------------------------------------------------------

const WATCHDOG_INTERVAL_MS = 10_000;
const HEALTH_TIMEOUT_MS = 5_000;
const STOP_WAIT_MS = 15_000;

interface PidLockFacts {
  pid: number;
  listen: string | null;
}

function readDesktopPidLock(): PidLockFacts | null {
  try {
    const lock = JSON.parse(
      readFileSync(path.join(getopenKalsHome(), "openkals.pid"), "utf-8"),
    ) as {
      pid?: unknown;
      desktopManaged?: unknown;
      listen?: unknown;
    };
    if (lock.desktopManaged !== true) return null;
    if (typeof lock.pid !== "number" || !Number.isInteger(lock.pid)) return null;
    return { pid: lock.pid, listen: typeof lock.listen === "string" ? lock.listen : null };
  } catch {
    return null;
  }
}

async function probeDesktopDaemonHealth(): Promise<DaemonHealth> {
  const lock = readDesktopPidLock();
  if (!lock) return "stopped";
  if (!isProcessRunning(lock.pid)) return "crashed";
  const tcp = lock.listen?.match(/^([\w.-]+):(\d+)$/);
  if (!tcp) return "healthy";
  try {
    const response = await fetch(`http://${tcp[1]}:${tcp[2]}/api/health`, {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    return response.ok ? "healthy" : "unresponsive";
  } catch {
    return "unresponsive";
  }
}

function processCommand(pid: number): Promise<string> {
  return new Promise((resolve) => {
    execFile("ps", ["-o", "command=", "-p", String(pid)], (error, stdout) =>
      resolve(error ? "" : stdout.trim()),
    );
  });
}

// A hung daemon is stopped by its pid only after `ps` shows it is the openKals supervisor, so
// a pid the system has since given to another program is never signalled.
async function stopUnresponsiveDaemon(): Promise<void> {
  const lock = readDesktopPidLock();
  if (!lock || !isProcessRunning(lock.pid)) return;
  const command = await processCommand(lock.pid);
  if (!/openKals Supervisor|supervisor-entrypoint/.test(command)) {
    throw new Error(`pid ${String(lock.pid)} is not the openKals supervisor`);
  }
  process.kill(lock.pid, "SIGTERM");
  const deadline = Date.now() + STOP_WAIT_MS;
  while (isProcessRunning(lock.pid) && Date.now() < deadline) await sleep(250);
  if (isProcessRunning(lock.pid)) process.kill(lock.pid, "SIGKILL");
  while (isProcessRunning(lock.pid)) await sleep(250);
}

async function restartForWatchdog(kind: DaemonRestartKind): Promise<boolean> {
  if (!(await getDesktopSettingsStore().get()).daemon.manageBuiltInDaemon) return false;
  if (kind === "unresponsive") await stopUnresponsiveDaemon();
  await startDaemon();
  return true;
}

function showWatchdogNotification(message: { title: string; body: string }): void {
  if (!Notification.isSupported()) return;
  new Notification({ title: message.title, body: message.body }).show();
}

/** Restarts a desktop-managed daemon that died or hung, until the app quits. */
export function startDesktopDaemonWatchdog(): () => void {
  const watchdog = createDaemonWatchdog({
    probe: probeDesktopDaemonHealth,
    restart: restartForWatchdog,
    notify: showWatchdogNotification,
    log: logDesktopDaemonLifecycle,
  });
  let stopped = false;
  const timer = setInterval(() => {
    if (!stopped) void watchdog.tick();
  }, WATCHDOG_INTERVAL_MS);
  const stop = () => {
    stopped = true;
    clearInterval(timer);
  };
  app.once("before-quit", stop);
  return stop;
}

// ---------------------------------------------------------------------------
// IPC registration
// ---------------------------------------------------------------------------

export function createDaemonCommandHandlers(): Record<string, DesktopCommandHandler> {
  const analytics = resolvePackagedAnalytics();
  const accounts = resolvePackagedAccountService();
  return {
    ...createDesktopSettingsCommandHandlers({ settingsStore: getDesktopSettingsStore() }),
    ...createDesktopAnalyticsCommandHandlers({ analytics }),
    ...createDesktopAccountCommandHandlers({
      accounts,
      analytics,
      hostClaims: createFirestoreHostClaimPublisher(),
    }),
    desktop_get_runtime_info: () => ({
      appVersion: resolveDesktopAppVersion(),
      runningUnderARM64Translation: isRunningUnderARM64Translation(),
    }),
    desktop_daemon_status: () => resolveDesktopDaemonStatus(),
    desktop_daemon_owner_connection_authenticated: async (args) => {
      if (typeof args?.serverId !== "string" || typeof args.password !== "string") {
        throw new Error("An authenticated local daemon connection is required");
      }
      const accepted = await daemonOwnerConnection.authenticated({
        serverId: args.serverId,
        password: args.password,
      });
      if (accepted) daemonOwnerSync.daemonReady();
      return { accepted };
    },
    start_desktop_daemon: () => startDaemon(),
    stop_desktop_daemon: (args) => stopDesktopDaemon(parseDesktopDaemonStopReason(args)),
    restart_desktop_daemon: () => restartDaemon(),
    desktop_daemon_logs: () => getDaemonLogs(),
    desktop_medic_state: () => readDesktopMedicState(),
    desktop_medic_config: (args) => patchDesktopMedicConfig(args),
    desktop_app_logs: () => getDesktopAppLogs(),
    desktop_get_system_idle_time: () => powerMonitor.getSystemIdleTime() * 1000,
    cli_daemon_status: () => getCliDaemonStatus(),
    write_attachment_base64: (args) => writeAttachmentBase64(args ?? {}),
    write_attachment_bytes: (args) => writeAttachmentBytes(args ?? {}),
    copy_attachment_file: (args) => copyAttachmentFileToManagedStorage(args ?? {}),
    read_file_base64: (args) => readManagedFileBase64(args ?? {}),
    delete_attachment_file: (args) => deleteManagedAttachmentFile(args ?? {}),
    garbage_collect_attachment_files: (args) => garbageCollectManagedAttachmentFiles(args ?? {}),
    open_local_daemon_transport: async (args) => {
      const target = LocalTransportTargetSchema.parse(args);
      return await openLocalTransportSession(target);
    },
    send_local_daemon_transport_message: async (args) => {
      await sendLocalTransportMessage(
        args as { sessionId: string; text?: string; binaryBase64?: string },
      );
    },
    close_local_daemon_transport: (args) => {
      const sessionId =
        typeof args === "object" && args !== null && "sessionId" in args
          ? (args as { sessionId: string }).sessionId
          : "";
      if (sessionId) closeLocalTransportSession(sessionId);
    },
    check_app_update: async (args) => {
      const currentVersion = resolveDesktopAppVersion();
      return checkForAppUpdate({
        currentVersion,
        releaseChannel: await resolveRequestedReleaseChannel(args),
        intent: parseAppUpdateCheckIntent(args),
      });
    },
    install_app_update: async (args) => {
      const currentVersion = resolveDesktopAppVersion();
      return downloadAndInstallUpdate(
        { currentVersion, releaseChannel: await resolveRequestedReleaseChannel(args) },
        async () => {
          const stopped = await stopDesktopDaemon("app_update");
          if (stopped.status !== "stopped" || stopped.error !== null || stopped.pid !== null) {
            throw new Error(
              "Desktop-managed work is still running. Close it before restarting to update.",
            );
          }
        },
      );
    },
    get_local_daemon_version: () => getLocalDaemonVersion(),
    install_cli: () => installCli(),
    get_cli_install_status: () => getCliInstallStatus(),
    read_legacy_skill_selection: () => readLegacySkillSelection(),
    delete_legacy_skill_selection: () => deleteLegacySkillSelection(),
    ...createIntakeHandlers(getopenKalsHome),
    ...createCloneHandlers(getopenKalsHome),
    ...createPaneHandlers(),
    ...createStudioHandlers(),
  };
}

export function registerDaemonManager(): void {
  const handlers = createDaemonCommandHandlers();
  onPackagedAccountSessionChanged((owner) => daemonOwnerSync.accountChanged(owner));

  ipcMain.handle(
    "openkals:invoke",
    async (_event, command: string, args?: Record<string, unknown>) => {
      const handler = handlers[command];
      if (!handler) {
        throw new Error(`Unknown desktop command: ${command}`);
      }
      return await handler(args);
    },
  );
}
