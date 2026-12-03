import { readFile, writeFile, mkdir, rename } from "node:fs/promises";
import path from "node:path";
import { app, BrowserWindow, Notification } from "electron";
import log from "electron-log/main";
import { resolveopenKalsHome, spawnProcess } from "@openkals/server";
import { getDesktopSettingsStore } from "../settings/desktop-settings-electron.js";
import { resolveExternalCliEntrypoint } from "../daemon/cli/entrypoints.js";
import { createNodeEntrypointInvocation } from "../daemon/runtime-paths.js";
import { createMedicSupervisor } from "./medic-supervisor.js";

// The desktop side of Factory Medic (design/factory-medic.md §14): start `openkals medic run`
// next to the daemon, keep it alive, show its asks, and serve its state to Settings even while
// the daemon is down.

const MEDIC_ASK_MESSAGE = "openkals:medic:ask";

interface MedicAsk {
  /** An ask waits on you; an action only says what Medic did. */
  kind?: "ask" | "action";
  title: string;
  body: string;
  factoryId: string;
  cwd: string;
  workspaceId: string | null;
  target: "run" | "decision" | "provider_setup" | "factory_settings";
  /** The healer chat behind this notice. */
  agentId?: string;
}

function medicDir(): string {
  return path.join(resolveopenKalsHome(), "medic");
}

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as unknown;
  } catch {
    return null;
  }
}

/** The local daemon's server id, so a click opens the right host. */
async function localServerId(): Promise<string | null> {
  try {
    const id = (await readFile(path.join(resolveopenKalsHome(), "server-id"), "utf8")).trim();
    return id.length > 0 ? id : null;
  } catch {
    return null;
  }
}

function showNotification(
  title: string,
  body: string,
  data?: Record<string, unknown>,
  silent = false,
): void {
  if (!Notification.isSupported()) return;
  const notification = new Notification({ title, body, silent });
  notification.on("click", () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win || win.isDestroyed()) return;
    win.show();
    if (win.isMinimized()) win.restore();
    win.focus();
    if (data) win.webContents.send("openkals:event:notification-click", { data });
  });
  notification.show();
}

/** Where clicking an ask lands: provider setup, or the run's Floor. */
function askTarget(ask: MedicAsk, serverId: string): Record<string, unknown> {
  if (ask.target === "provider_setup") return { serverId, settingsSection: "providers" };
  if (ask.target === "factory_settings") return { serverId, settingsSection: "factory" };
  // A healer notice opens the Healer chat, where you can read its reasoning and talk to it.
  if (ask.agentId && ask.workspaceId) {
    return { serverId, workspaceId: ask.workspaceId, agentId: ask.agentId };
  }
  if (ask.workspaceId) {
    return { serverId, workspaceId: ask.workspaceId, factoryPanelId: "factory-floor" };
  }
  return { serverId };
}

async function showAsk(ask: MedicAsk): Promise<void> {
  const serverId = await localServerId();
  // Heals only tell you; asks wait on you and make a sound.
  showNotification(
    ask.title,
    ask.body,
    serverId ? askTarget(ask, serverId) : undefined,
    ask.kind === "action",
  );
}

function isAskMessage(message: unknown): message is { type: string; ask: MedicAsk } {
  return (
    typeof message === "object" &&
    message !== null &&
    (message as { type?: unknown }).type === MEDIC_ASK_MESSAGE &&
    typeof (message as { ask?: unknown }).ask === "object"
  );
}

function spawnMedic() {
  const invocation = createNodeEntrypointInvocation({
    entrypoint: resolveExternalCliEntrypoint(),
    argvMode: "node-script",
    args: ["medic", "run"],
    baseEnv: process.env,
  });
  const child = spawnProcess(invocation.command, invocation.args, {
    envMode: "internal",
    env: invocation.env,
    envOverlay: { OPENKALS_HOME: resolveopenKalsHome() },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  child.stdout?.on("data", (chunk: Buffer) => log.info(`[medic] ${chunk.toString().trimEnd()}`));
  child.stderr?.on("data", (chunk: Buffer) => log.warn(`[medic] ${chunk.toString().trimEnd()}`));
  child.on("message", (message: unknown) => {
    if (isAskMessage(message)) void showAsk(message.ask);
  });
  child.on("error", (error) => log.warn("[medic] process error", error));
  return child;
}

/** When Medic last started a check, from the heartbeat it writes at the start of each one. */
async function readMedicHeartbeat(): Promise<number | null> {
  const beat = (await readJson(path.join(medicDir(), "heartbeat.json"))) as { at?: unknown } | null;
  const at = typeof beat?.at === "string" ? Date.parse(beat.at) : Number.NaN;
  return Number.isFinite(at) ? at : null;
}

/** Starts Medic when the app manages its own daemon; stops it when the app quits. */
export async function startDesktopMedic(): Promise<void> {
  const settings = await getDesktopSettingsStore().get();
  if (!settings.daemon.manageBuiltInDaemon) return;
  const supervisor = createMedicSupervisor({
    spawn: spawnMedic,
    notify: ({ title, body }) => showNotification(title, body),
    log: (message, details) => log.info(`[medic] ${message}`, details ?? {}),
    heartbeat: readMedicHeartbeat,
  });
  supervisor.start();
  app.once("before-quit", () => supervisor.stop());
}

// ---------------------------------------------------------------------------
// State and switches for Settings → Factory → Medic
// ---------------------------------------------------------------------------

interface MedicConfig {
  enabled: boolean;
  leaveAlone: string[];
  /** "auto", or a provider/model ref the user picked. */
  model: string;
  /** Seconds a problem lasts before Medic heals it (30 to 360), or 0 for auto heal off. */
  healAfterSeconds: number;
}

function healAfter(value: unknown, fallback = 60): number {
  if (value === 0) return 0;
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(360, Math.max(30, Math.round(value)));
}

const MODEL_REF = /^[^/\s]+\/[^/\s]+(?:\/[^/\s]+)*$/;

function parseConfig(raw: unknown): MedicConfig {
  const record = (raw ?? {}) as Record<string, unknown>;
  return {
    enabled: record.enabled !== false,
    leaveAlone: Array.isArray(record.leaveAlone)
      ? record.leaveAlone.filter((id): id is string => typeof id === "string" && id.length > 0)
      : [],
    model: typeof record.model === "string" && MODEL_REF.test(record.model) ? record.model : "auto",
    healAfterSeconds: healAfter(record.healAfterSeconds),
  };
}

export async function readDesktopMedicState(): Promise<{
  config: MedicConfig;
  state: unknown;
  heartbeat: unknown;
}> {
  const dir = medicDir();
  const [config, state, heartbeat] = await Promise.all([
    readJson(path.join(dir, "config.json")),
    readJson(path.join(dir, "state.json")),
    readJson(path.join(dir, "heartbeat.json")),
  ]);
  return { config: parseConfig(config), state, heartbeat };
}

export async function patchDesktopMedicConfig(args: unknown): Promise<MedicConfig> {
  const patch = (args ?? {}) as {
    enabled?: unknown;
    leaveAlone?: unknown;
    factoryId?: unknown;
    model?: unknown;
    healAfterSeconds?: unknown;
  };
  const dir = medicDir();
  const file = path.join(dir, "config.json");
  const current = parseConfig(await readJson(file));
  const next: MedicConfig = { ...current };
  if (typeof patch.enabled === "boolean") next.enabled = patch.enabled;
  if (typeof patch.healAfterSeconds === "number") {
    next.healAfterSeconds = healAfter(patch.healAfterSeconds, current.healAfterSeconds);
  }
  if (patch.model === "auto" || (typeof patch.model === "string" && MODEL_REF.test(patch.model))) {
    next.model = patch.model;
  }
  if (typeof patch.factoryId === "string" && typeof patch.leaveAlone === "boolean") {
    const others = current.leaveAlone.filter((id) => id !== patch.factoryId);
    next.leaveAlone = patch.leaveAlone ? [...others, patch.factoryId] : others;
  }
  await mkdir(dir, { recursive: true });
  const temp = `${file}.${String(process.pid)}.tmp`;
  await writeFile(temp, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  await rename(temp, file);
  return next;
}
