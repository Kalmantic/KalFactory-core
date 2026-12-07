import type { DaemonClient } from "@openkals/client/internal/daemon-client";
import type { PluginListItem } from "@openkals/protocol/messages";
import { resolveStructuredResponseMessage } from "../commands/agent/run.js";
import { connectToDaemon } from "../utils/client.js";
import type { ActionResult, MedicPorts, StationCommand } from "./medic.js";
import { providerReadiness } from "./model.js";
import type { RunHealth, RunRef } from "./types.js";

// Medic's only way to the daemon: one client connection, the same one the CLI uses (R5). Every
// call has a timeout so a hung daemon or plugin can never hang Medic.

const FACTORY_PLUGIN_ID = "software-factory";
const QUICK_MS = 5_000;
const READ_MS = 30_000;
const ACT_MS = 90_000;
const HEALER_WAIT_MS = 5 * 60_000;

function withTimeout<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${String(ms)} ms`)), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

const WORKSPACE_GONE = /^Workspace (\S+ not found|not found: )/;

/**
 * Creates an agent in the run's workspace. A run reopened from an old copy, or rebuilt from its
 * JSON, can name a workspace the daemon has archived or never had; the agent then goes in by the
 * run's folder, where the daemon finds or makes the workspace.
 */
export async function createInRunWorkspace<T>(
  workspaceId: string | null,
  create: (workspaceId: string | null) => Promise<T>,
): Promise<T> {
  if (!workspaceId) return create(null);
  try {
    return await create(workspaceId);
  } catch (error) {
    if (!(error instanceof Error) || !WORKSPACE_GONE.test(error.message)) throw error;
    return create(null);
  }
}

function actionResult(output: unknown): ActionResult {
  const record = (output ?? {}) as Record<string, unknown>;
  return {
    ok: record.ok === true,
    code: typeof record.code === "string" ? record.code : null,
    message: typeof record.message === "string" ? record.message : null,
  };
}

function runInput(run: RunRef) {
  return {
    cwd: run.cwd,
    ...(run.workspaceId ? { workspaceId: run.workspaceId } : {}),
    factoryId: run.factoryId,
  };
}

export function createDaemonPorts(options: { host?: string } = {}): MedicPorts & {
  close(): Promise<void>;
} {
  let client: DaemonClient | null = null;
  let plugins: PluginListItem[] = [];

  async function connected(): Promise<DaemonClient> {
    if (client?.isConnected) return client;
    await drop();
    client = await connectToDaemon({ host: options.host, timeout: QUICK_MS });
    return client;
  }

  async function drop(): Promise<void> {
    const stale = client;
    client = null;
    await stale?.close().catch(() => undefined);
  }

  async function rpc(method: string, input: unknown, ms: number): Promise<unknown> {
    const daemon = await connected();
    try {
      return await withTimeout(
        daemon.invokePluginRpc(FACTORY_PLUGIN_ID, method, input),
        ms,
        method,
      );
    } catch (error) {
      if (!daemon.isConnected) await drop();
      throw error;
    }
  }

  return {
    async daemonAnswers() {
      try {
        const daemon = await connected();
        plugins = await withTimeout(daemon.listPlugins(), QUICK_MS, "listPlugins");
        return true;
      } catch {
        await drop();
        return false;
      }
    },
    async listRuns() {
      try {
        const output = (await rpc("factory.sidebar.summary", {}, READ_MS)) as {
          rows?: {
            factoryId: string;
            cwd: string;
            workspaceId: string | null;
            name: string;
            status: string;
            lastActivityAt: string | null;
            runUntilComplete?: boolean;
          }[];
        };
        return (output.rows ?? []).map((row) => ({
          factoryId: row.factoryId,
          cwd: row.cwd,
          workspaceId: row.workspaceId,
          name: row.name,
          status: row.status,
          lastActivityAt: row.lastActivityAt ?? null,
          runUntilComplete: row.runUntilComplete,
        }));
      } catch {
        return null;
      }
    },
    async health(run) {
      try {
        const output = (await rpc("factory.run.health", runInput(run), READ_MS)) as {
          ok?: boolean;
          health?: RunHealth | null;
        };
        return output.ok === true && output.health ? output.health : null;
      } catch {
        return null;
      }
    },
    async providers() {
      try {
        const daemon = await connected();
        const snapshot = await withTimeout(daemon.getProvidersSnapshot(), READ_MS, "providers");
        return providerReadiness(snapshot.entries);
      } catch {
        return null;
      }
    },
    async factoryPlugin() {
      const plugin = plugins.find((entry) => entry.id === FACTORY_PLUGIN_ID);
      if (!plugin) return "missing";
      return plugin.status === "running" ? "running" : "stopped";
    },
    async reloadFactoryPlugin() {
      const daemon = await connected();
      await withTimeout(daemon.reloadPlugin(FACTORY_PLUGIN_ID), ACT_MS, "reloadPlugin");
    },
    async command(run, kind, expectedRevision, expectedActivityRevision) {
      return actionResult(
        await rpc(
          "factory.command",
          {
            ...runInput(run),
            command: {
              id: `cmd_medic_${kind}_${String(Date.now())}`,
              expectedRevision,
              kind,
              ...(expectedActivityRevision === undefined ? {} : { expectedActivityRevision }),
            },
          },
          ACT_MS,
        ),
      );
    },
    async stationControl(run, command: StationCommand) {
      if (!run.workspaceId) return { ok: false, code: "workspace_unknown", message: null };
      return actionResult(
        await rpc(
          "factory.station.control",
          {
            cwd: run.cwd,
            workspaceId: run.workspaceId,
            factoryId: run.factoryId,
            command: { id: `cmd_medic_${command.kind}_${String(Date.now())}`, ...command },
          },
          ACT_MS,
        ),
      );
    },
    async record(run, entry) {
      await rpc("factory.run.medic.record", { ...runInput(run), entry }, READ_MS);
    },
    async startHealer(run, input) {
      const daemon = await connected();
      const agent = await createInRunWorkspace(run.workspaceId ?? null, (workspaceId) =>
        withTimeout(
          daemon.createAgent({
            provider: input.provider as never,
            model: input.model,
            modeId: input.modeId,
            cwd: run.cwd,
            ...(workspaceId ? { workspaceId } : {}),
            title: `Healer · ${run.name}`,
            initialPrompt: input.prompt,
            outputSchema: input.outputSchema,
            labels: { medic: "healer", "medic-factory": run.factoryId },
          }),
          ACT_MS,
          "createAgent",
        ),
      );
      return agent.id;
    },
    async healerAnswer(agentId, followUp) {
      const daemon = await connected();
      if (followUp) await withTimeout(daemon.sendMessage(agentId, followUp), ACT_MS, "sendMessage");
      let state = await daemon.waitForFinish(agentId, HEALER_WAIT_MS);
      // The healer only reads. Any tool it asks permission for is refused, and it answers
      // from the facts it was given.
      for (let refusals = 0; state.status === "permission" && refusals < 3; refusals += 1) {
        const pending = state.final?.pendingPermissions ?? [];
        for (const permission of pending) {
          await daemon.respondToPermission(agentId, permission.id, {
            behavior: "deny",
            message: "The healer only reads. Do not run commands; answer from what you have.",
          });
        }
        state = await daemon.waitForFinish(agentId, HEALER_WAIT_MS);
      }
      if (state.status !== "idle") return { text: null, problem: state.status };
      const text = await resolveStructuredResponseMessage({
        client: daemon,
        agentId,
        lastMessage: state.lastMessage ?? null,
      });
      return { text, problem: text ? null : "empty" };
    },
    async storageSuggestions() {
      try {
        const output = (await rpc("factory.storage.scan", {}, READ_MS)) as {
          ok?: boolean;
          suggested?: { estimatedBytes: number | null }[];
        };
        if (output.ok !== true) return null;
        const suggested = output.suggested ?? [];
        return {
          count: suggested.length,
          bytes: suggested.reduce((sum, record) => sum + (record.estimatedBytes ?? 0), 0),
        };
      } catch {
        return null;
      }
    },
    close: drop,
  };
}
