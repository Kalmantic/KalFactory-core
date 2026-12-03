import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { PassThrough } from "node:stream";
import pino from "pino";
import { describe, expect, it } from "vitest";

import type { AgentSessionConfig, AgentStreamEvent } from "../../agent-sdk-types.js";
import { AgyAgentClient } from "./agent.js";

class FakeAgyChild extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly pid = 4242;
  killed = false;

  constructor() {
    super();
    this.stdout.on("end", () => {
      queueMicrotask(() => this.emit("exit", 0, null));
    });
  }

  kill(): boolean {
    this.killed = true;
    queueMicrotask(() => this.emit("exit", 0, null));
    return true;
  }

  writeLines(lines: string[]): void {
    for (const line of lines) {
      this.stdout.write(`${line}\n`);
    }
    this.stdout.end();
  }
}

function createConfig(overrides: Partial<AgentSessionConfig> = {}): AgentSessionConfig {
  return {
    provider: "agy",
    cwd: "/tmp/agy-agent-test",
    modeId: "accept-edits",
    model: "gemini-3.8-flash-low",
    ...overrides,
  };
}

describe("AgyAgentClient", () => {
  it("turns a print stream-json run into a completed agent session", async () => {
    const child = new FakeAgyChild();
    const spawned: Array<{ command: string; args: string[]; cwd?: string }> = [];
    const client = new AgyAgentClient({
      logger: pino({ level: "silent" }),
      spawn: (command, args, options) => {
        spawned.push({
          command,
          args,
          cwd: typeof options?.cwd === "string" ? options.cwd : undefined,
        });
        queueMicrotask(() => {
          child.writeLines([
            JSON.stringify({ event: "init", conversation_id: "conv-agy" }),
            JSON.stringify({
              event: "step_update",
              step_update: {
                step_index: 2,
                state: "ACTIVE",
                step_type: "tool",
                tool_name: "write_to_file",
                tool_info: { parameters: { TargetFile: "/tmp/agy-agent-test/SMOKE.md" } },
              },
            }),
            JSON.stringify({
              event: "step_update",
              step_update: {
                step_index: 2,
                state: "DONE",
                step_type: "tool",
                tool_name: "write_to_file",
                tool_info: { parameters: { TargetFile: "/tmp/agy-agent-test/SMOKE.md" } },
              },
            }),
            JSON.stringify({
              event: "step_update",
              step_update: { step_type: "agent_response", text_delta: "SMOKE_OK\n" },
            }),
            JSON.stringify({
              event: "result",
              result: {
                conversation_id: "conv-agy",
                status: "SUCCESS",
                response: "SMOKE_OK\n",
                usage: { input_tokens: 9, output_tokens: 3 },
              },
            }),
          ]);
        });
        return child as unknown as ChildProcess;
      },
    });

    const session = await client.createSession(createConfig());
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    const result = await session.run("Create SMOKE.md");

    expect(spawned).toEqual([
      {
        command: "agy",
        cwd: "/tmp/agy-agent-test",
        args: expect.arrayContaining([
          "--mode",
          "accept-edits",
          "--dangerously-skip-permissions",
          "--print=Create SMOKE.md",
        ]),
      },
    ]);
    expect(result.finalText).toBe("SMOKE_OK\n");
    expect(result.canceled).toBeFalsy();
    expect(session.describePersistence()?.nativeHandle).toBe("conv-agy");
    expect(events.map((event) => event.type)).toEqual([
      "thread_started",
      "timeline",
      "turn_started",
      "timeline",
      "timeline",
      "timeline",
      "turn_completed",
    ]);
  });

  it("parses agy models into the catalog", async () => {
    const client = new AgyAgentClient({
      logger: pino({ level: "silent" }),
      exec: async () => ({
        stdout: "gemini-3.8-flash-low\tGemini 3.8 Flash (Low)\n",
        stderr: "",
      }),
    });

    const catalog = await client.fetchCatalog({ scope: "global", force: true });
    expect(catalog.defaultModeId).toBe("accept-edits");
    expect(catalog.modes.map((mode) => mode.id)).toEqual(["plan", "accept-edits"]);
    expect(catalog.models[0]?.id).toBe("gemini-3.8-flash-low");
  });
});
