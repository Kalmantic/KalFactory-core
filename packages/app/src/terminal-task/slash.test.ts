import { describe, expect, it } from "vitest";
import type { ClientSlashCommand } from "@/client-slash-commands";
import { handleTerminalSlashCommand, resetTerminalTaskHistory, terminalTaskHistory } from "./slash";

function command(partial: Pick<ClientSlashCommand, "kind" | "argument">): ClientSlashCommand {
  return {
    name: "run",
    aliases: [],
    description: "",
    descriptionKey: "composer.clientCommands.terminalRun",
    argumentHint: "",
    execution: "immediate",
    takesArgument: "required",
    ...partial,
  };
}

describe("handleTerminalSlashCommand", () => {
  it("previews a spoken task and runs it only on /go", async () => {
    resetTerminalTaskHistory();
    const drafts: string[] = [];
    const opened: string[] = [];
    const ran: string[][] = [];
    const previewed = await handleTerminalSlashCommand({
      command: command({ kind: "preview-terminal", argument: "run the tests" }),
      cwd: "/repo",
      client: null,
      editText: (text) => drafts.push(text),
      openTerminal: (terminalId) => opened.push(terminalId),
    });
    expect(previewed).toBe(true);
    expect(drafts[0]).toContain("/go npm test");
    expect(opened).toEqual([]);

    const started = await handleTerminalSlashCommand({
      command: command({ kind: "run-terminal", argument: "npm test" }),
      cwd: "/repo",
      client: {
        createTerminal: async (_cwd, _name, _requestId, options) => {
          ran.push(options?.args ?? []);
          return { terminal: { id: "term-1" } };
        },
      },
      editText: (text) => drafts.push(text),
      openTerminal: (terminalId) => opened.push(terminalId),
    });
    expect(started).toBe(true);
    expect(ran).toEqual([["-lc", "npm test"]]);
    expect(opened).toEqual(["term-1"]);
    expect(terminalTaskHistory()[0]?.command).toBe("npm test");
  });

  it("turns /explain into a prompt instead of a shell command", async () => {
    resetTerminalTaskHistory();
    const drafts: string[] = [];
    await handleTerminalSlashCommand({
      command: command({ kind: "explain-error", argument: "npm ERR! missing script" }),
      cwd: "/repo",
      client: null,
      editText: (text) => drafts.push(text),
      openTerminal: () => undefined,
    });
    expect(drafts[0]).toContain("npm ERR! missing script");
    expect(drafts[0]?.startsWith("/go")).toBe(false);
  });
});
