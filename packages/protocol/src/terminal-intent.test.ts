import { describe, expect, it } from "vitest";
import {
  explainErrorPrompt,
  formatTerminalPreview,
  isRiskyCommand,
  lastTerminalTask,
  proposeTerminalCommand,
  rememberTerminalTask,
  spokenConfirmation,
} from "./terminal-intent.js";

describe("proposeTerminalCommand", () => {
  it("maps everyday phrases and voice macros to one command", () => {
    expect(proposeTerminalCommand("run the tests")).toMatchObject({
      command: "npm test",
      confident: true,
      risky: false,
    });
    expect(proposeTerminalCommand("status").command).toBe("git status --short");
    expect(proposeTerminalCommand("what's my branch").command).toBe("git branch --show-current");
    expect(proposeTerminalCommand("git diff --stat").command).toBe("git diff --stat");
  });

  it("does not invent a command for an open question", () => {
    const proposal = proposeTerminalCommand("why is the build red");
    expect(proposal.command).toBeNull();
    expect(proposal.confident).toBe(false);
  });

  it("flags destructive commands and says so out loud", () => {
    const proposal = proposeTerminalCommand("rm -rf dist");
    expect(proposal.risky).toBe(true);
    expect(proposal.spoken).toBe(spokenConfirmation("rm -rf dist", true));
    expect(isRiskyCommand("git status")).toBe(false);
    expect(isRiskyCommand("git push origin main")).toBe(true);
  });

  it("previews a /go line instead of running the command", () => {
    expect(formatTerminalPreview(proposeTerminalCommand("run the tests"))).toContain(
      "/go npm test",
    );
  });

  it("keeps history so the last task can be repeated", () => {
    const history = rememberTerminalTask([], { phrase: "tests", command: "npm test" }, "t1");
    expect(lastTerminalTask(history)?.command).toBe("npm test");
    expect(explainErrorPrompt("npm ERR! missing script")).toContain("npm ERR! missing script");
  });
});
