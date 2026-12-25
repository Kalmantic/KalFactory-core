import type { Agent } from "@/stores/session-store";
import type { WorkspaceDraftTabSetup } from "@/workspace-tabs/model";

export type ClientSlashCommandKind =
  | "archive-agent"
  | "replace-agent-with-draft"
  | "preview-terminal"
  | "run-terminal"
  | "rerun-terminal"
  | "explain-error";
export type ClientSlashCommandExecution = "immediate" | "insert";
export type ClientSlashArgument = "none" | "required" | "optional";

export interface ClientSlashCommand {
  name: string;
  aliases: readonly string[];
  description: string;
  descriptionKey:
    | "composer.clientCommands.archiveAgent"
    | "composer.clientCommands.freshDraft"
    | "composer.clientCommands.terminalRun"
    | "composer.clientCommands.terminalGo"
    | "composer.clientCommands.explainError"
    | "composer.clientCommands.rerunTask";
  argumentHint: string;
  kind: ClientSlashCommandKind;
  execution: ClientSlashCommandExecution;
  takesArgument: ClientSlashArgument;
  /** Set when a typed command is resolved. Catalog entries leave this empty. */
  argument?: string;
}

export const CLIENT_SLASH_COMMANDS: readonly ClientSlashCommand[] = [
  {
    name: "exit",
    aliases: ["quit", "q"],
    description: "Archive the current agent",
    descriptionKey: "composer.clientCommands.archiveAgent",
    argumentHint: "",
    kind: "archive-agent",
    execution: "immediate",
    takesArgument: "none",
  },
  {
    name: "clear",
    aliases: ["new"],
    description: "Archive this agent and start a fresh draft",
    descriptionKey: "composer.clientCommands.freshDraft",
    argumentHint: "",
    kind: "replace-agent-with-draft",
    execution: "immediate",
    takesArgument: "none",
  },
  {
    name: "run",
    aliases: ["sh"],
    description: "Preview a terminal task",
    descriptionKey: "composer.clientCommands.terminalRun",
    argumentHint: "task",
    kind: "preview-terminal",
    execution: "immediate",
    takesArgument: "required",
  },
  {
    name: "go",
    aliases: [],
    description: "Run the confirmed command",
    descriptionKey: "composer.clientCommands.terminalGo",
    argumentHint: "command",
    kind: "run-terminal",
    execution: "immediate",
    takesArgument: "required",
  },
  {
    name: "again",
    aliases: ["rerun"],
    description: "Re-run the last terminal task",
    descriptionKey: "composer.clientCommands.rerunTask",
    argumentHint: "",
    kind: "rerun-terminal",
    execution: "immediate",
    takesArgument: "none",
  },
  {
    name: "explain",
    aliases: [],
    description: "Explain the last error",
    descriptionKey: "composer.clientCommands.explainError",
    argumentHint: "error",
    kind: "explain-error",
    execution: "immediate",
    takesArgument: "optional",
  },
];

const COMMAND_BY_NAME = new Map<string, ClientSlashCommand>();
for (const command of CLIENT_SLASH_COMMANDS) {
  COMMAND_BY_NAME.set(command.name, command);
  for (const alias of command.aliases) {
    COMMAND_BY_NAME.set(alias, command);
  }
}

export function resolveClientSlashCommand(input: {
  text: string;
  hasAttachments: boolean;
}): ClientSlashCommand | null {
  if (input.hasAttachments) {
    return null;
  }

  const lines = input.text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const commands = lines.filter((line) => !line.startsWith("#"));
  if (commands.length !== 1) return null;
  const commandLine = commands[0];
  if (!commandLine?.startsWith("/")) return null;

  const body = commandLine.slice(1).trim();
  const space = body.indexOf(" ");
  const commandName = (space === -1 ? body : body.slice(0, space)).toLowerCase();
  const argument = space === -1 ? "" : body.slice(space + 1).trim();
  const command = COMMAND_BY_NAME.get(commandName);
  if (!command) return null;
  if (command.takesArgument === "none" && argument.length > 0) return null;
  if (command.takesArgument === "required" && argument.length === 0) return null;
  return { ...command, argument };
}

export function buildDraftAgentSetup(agent: Agent): WorkspaceDraftTabSetup {
  const featureValues: Record<string, unknown> = {};
  for (const feature of agent.features ?? []) {
    featureValues[feature.id] = feature.value;
  }

  return {
    provider: agent.provider,
    cwd: agent.cwd,
    modeId: agent.currentModeId ?? agent.runtimeInfo?.modeId ?? null,
    model: agent.model ?? agent.runtimeInfo?.model ?? null,
    thinkingOptionId: agent.thinkingOptionId ?? agent.runtimeInfo?.thinkingOptionId ?? null,
    featureValues,
  };
}
