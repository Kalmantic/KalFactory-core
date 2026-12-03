import { Command } from "commander";
import type { PluginListItem, PluginLogEntry } from "@openkals/protocol/messages";
import type {
  CommandError,
  CommandOptions,
  ListResult,
  OutputSchema,
  SingleResult,
} from "../../output/index.js";
import { withOutput } from "../../output/index.js";
import { addJsonAndDaemonHostOptions, addJsonOption } from "../../utils/command-options.js";
import { scaffoldPluginDirectory, type PluginScaffold } from "./scaffold.js";
import { withPluginLogsClient, withPluginManagementClient, withPluginRpcClient } from "./shared.js";

interface PluginOptions extends CommandOptions {
  host?: string;
  id?: string;
}

interface PluginRpcOptions extends PluginOptions {
  input?: string;
}

export interface PluginRpcResult {
  pluginId: string;
  method: string;
  output: unknown;
}

const pluginSchema: OutputSchema<PluginListItem> = {
  idField: "id",
  columns: [
    { header: "PLUGIN", field: "id", width: 20 },
    { header: "STATUS", field: "status", width: 10 },
    { header: "ENABLED", field: (plugin) => (plugin.enabled ? "yes" : "no"), width: 8 },
    { header: "DIRECTORY", field: "path", width: 40 },
    { header: "ERROR", field: (plugin) => plugin.error ?? "", width: 40 },
  ],
};

const scaffoldSchema: OutputSchema<PluginScaffold> = {
  idField: "id",
  columns: [
    { header: "PLUGIN", field: "id", width: 20 },
    { header: "DIRECTORY", field: "directory", width: 60 },
  ],
};

const pluginLogsSchema: OutputSchema<PluginLogEntry> = {
  idField: (entry) => String(entry.sequence),
  columns: [
    { header: "TIME", field: "timestamp", width: 24 },
    { header: "STREAM", field: "stream", width: 8 },
    { header: "MESSAGE", field: "message", width: 80 },
  ],
};

const pluginRpcSchema: OutputSchema<PluginRpcResult> = {
  idField: (result) => `${result.pluginId}.${result.method}`,
  columns: [{ header: "OUTPUT", field: (result) => JSON.stringify(result.output) }],
  renderHuman(result) {
    const entries = result.type === "single" ? [result.data] : result.data;
    return entries
      .map(({ output }) =>
        typeof output === "string" ? output : (JSON.stringify(output, null, 2) ?? String(output)),
      )
      .join("\n");
  },
  serialize: (result) => result.output,
};

export async function runPluginInitCommand(
  directory: string,
  options: PluginOptions,
  _command: Command,
): Promise<SingleResult<PluginScaffold>> {
  return {
    type: "single",
    data: await scaffoldPluginDirectory(directory, options.id),
    schema: scaffoldSchema,
  };
}

export async function runPluginListCommand(
  options: PluginOptions,
  _command: Command,
): Promise<ListResult<PluginListItem>> {
  const data = await withPluginManagementClient(options.host, (client) => client.listPlugins());
  return { type: "list", data, schema: pluginSchema };
}

export async function runPluginLogsCommand(
  pluginId: string,
  options: PluginOptions,
  _command: Command,
): Promise<ListResult<PluginLogEntry>> {
  const data = await withPluginLogsClient(options.host, (client) => client.getPluginLogs(pluginId));
  return { type: "list", data, schema: pluginLogsSchema };
}

export async function runPluginRpcCommand(
  pluginId: string,
  method: string,
  options: PluginRpcOptions,
  _command: Command,
): Promise<SingleResult<PluginRpcResult>> {
  if (options.input === undefined) {
    throw {
      code: "INVALID_OPTIONS",
      message: "Missing required option: --input <json>",
    } satisfies CommandError;
  }

  let input: unknown;
  try {
    input = JSON.parse(options.input);
  } catch (error) {
    throw {
      code: "INVALID_JSON",
      message: `Invalid JSON for --input: ${error instanceof Error ? error.message : String(error)}`,
      details: 'Provide valid JSON, e.g. --input \'{"key":"value"}\'',
    } satisfies CommandError;
  }

  const output = await withPluginRpcClient(options.host, (client) =>
    client.invokePluginRpc(pluginId, method, input),
  );
  return { type: "single", data: { pluginId, method, output }, schema: pluginRpcSchema };
}

async function install(
  directory: string,
  options: PluginOptions,
  _command: Command,
): Promise<SingleResult<PluginListItem>> {
  const data = await withPluginManagementClient(options.host, (client) =>
    client.installDirectoryPlugin(directory, options.id),
  );
  return { type: "single", data, schema: pluginSchema };
}

async function act(
  action: "reload" | "enable" | "disable",
  pluginId: string,
  options: PluginOptions,
): Promise<SingleResult<PluginListItem>> {
  const data = await withPluginManagementClient(options.host, (client) =>
    client[`${action}Plugin`](pluginId),
  );
  return { type: "single", data, schema: pluginSchema };
}

async function remove(
  pluginId: string,
  options: PluginOptions,
  _command: Command,
): Promise<SingleResult<PluginListItem>> {
  const data = await withPluginManagementClient(options.host, async (client) => {
    const current = (await client.listPlugins()).find((plugin) => plugin.id === pluginId);
    if (!current) throw new Error(`Plugin is not configured: ${pluginId}`);
    await client.removePlugin(pluginId);
    return { ...current, enabled: false, status: "disabled" as const };
  });
  return { type: "single", data, schema: pluginSchema };
}

export function createPluginCommand(): Command {
  const plugin = new Command("plugin").description("Manage trusted local plugins");
  addJsonOption(
    plugin
      .command("init")
      .description("Create a typecheckable local plugin")
      .argument("<directory>")
      .option("--id <id>", "Manifest plugin ID (defaults to the directory name)"),
  ).action(withOutput(runPluginInitCommand));
  addJsonAndDaemonHostOptions(plugin.command("ls").description("List configured plugins")).action(
    withOutput(runPluginListCommand),
  );
  addJsonAndDaemonHostOptions(
    plugin.command("logs").description("Show recent plugin output").argument("<id>"),
  ).action(withOutput(runPluginLogsCommand));
  addJsonAndDaemonHostOptions(
    plugin
      .command("rpc")
      .description("Invoke a plugin RPC")
      .argument("<id>", "Runtime plugin ID")
      .argument("<method>", "Plugin RPC method")
      .requiredOption("--input <json>", "RPC input (JSON)"),
  ).action(withOutput(runPluginRpcCommand));
  addJsonAndDaemonHostOptions(
    plugin
      .command("install")
      .description("Install a local plugin directory")
      .argument("<directory>", "Host filesystem directory")
      .option("--id <id>", "Runtime plugin ID (defaults to openkals-plugin.json id)"),
  ).action(withOutput(install));
  for (const action of ["reload", "enable", "disable"] as const) {
    addJsonAndDaemonHostOptions(
      plugin.command(action).description(`${action} a local plugin`).argument("<id>"),
    ).action(
      withOutput((id: string, options: PluginOptions, _command: Command) =>
        act(action, id, options),
      ),
    );
  }
  addJsonAndDaemonHostOptions(
    plugin.command("remove").description("Remove plugin configuration").argument("<id>"),
  ).action(withOutput(remove));
  return plugin;
}
