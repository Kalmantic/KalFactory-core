import {
  explainErrorPrompt,
  formatTerminalPreview,
  lastTerminalTask,
  proposeTerminalCommand,
  rememberTerminalTask,
  type TerminalTaskRecord,
} from "@openkals/protocol/terminal-intent";
import type { ClientSlashCommand } from "@/client-slash-commands";

export interface TerminalLauncher {
  createTerminal(
    cwd: string,
    name?: string,
    requestId?: string,
    options?: { command?: string; args?: string[]; workspaceId?: string },
  ): Promise<{ terminal?: { id: string } | null; error?: string | null }>;
}

const history: TerminalTaskRecord[] = [];

export function resetTerminalTaskHistory(): void {
  history.length = 0;
}

export function terminalTaskHistory(): readonly TerminalTaskRecord[] {
  return history;
}

export interface TerminalSlashInput {
  command: ClientSlashCommand;
  cwd: string;
  workspaceId?: string;
  client: TerminalLauncher | null;
  editText: (text: string) => void;
  openTerminal: (terminalId: string) => void;
}

function isTerminalSlash(kind: ClientSlashCommand["kind"]): boolean {
  return (
    kind === "preview-terminal" ||
    kind === "run-terminal" ||
    kind === "rerun-terminal" ||
    kind === "explain-error"
  );
}

export async function handleTerminalSlashCommand(input: TerminalSlashInput): Promise<boolean> {
  if (!isTerminalSlash(input.command.kind)) return false;

  if (input.command.kind === "explain-error") {
    const last = lastTerminalTask(history);
    const detail = input.command.argument?.trim() || last?.command || "";
    input.editText(explainErrorPrompt(detail));
    return true;
  }

  if (input.command.kind === "preview-terminal" || input.command.kind === "rerun-terminal") {
    const phrase =
      input.command.kind === "rerun-terminal"
        ? (lastTerminalTask(history)?.command ?? "")
        : (input.command.argument ?? "");
    if (!phrase) {
      input.editText("# No terminal task yet. Try /run the tests");
      return true;
    }
    input.editText(formatTerminalPreview(proposeTerminalCommand(phrase)));
    return true;
  }

  const command = input.command.argument?.trim() ?? "";
  if (!command) {
    input.editText("# Add a command after /go");
    return true;
  }
  if (!input.client) {
    input.editText("# The host is not connected, so the command was not run.");
    return true;
  }
  const payload = await input.client.createTerminal(input.cwd, "Task", undefined, {
    command: "bash",
    args: ["-lc", command],
    workspaceId: input.workspaceId,
  });
  if (!payload.terminal) {
    input.editText(`# ${payload.error ?? "The terminal did not start."}\n/go ${command}`);
    return true;
  }
  const next = rememberTerminalTask(
    history,
    { phrase: command, command },
    new Date().toISOString(),
  );
  history.length = 0;
  history.push(...next);
  input.openTerminal(payload.terminal.id);
  return true;
}
