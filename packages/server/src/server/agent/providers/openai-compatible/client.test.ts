import { describe, expect, it } from "vitest";
import pino from "pino";

import { OpenModelsAgentClient } from "./client.js";
import type { AgentStreamEvent } from "../../agent-sdk-types.js";

const logger = pino({ level: "silent" });

const runtime = {
  env: {
    OPENAI_BASE_URL: "http://127.0.0.1:11434/v1",
    OPENAI_API_KEY: "ollama",
    OPENAI_MODEL: "llama3.1",
  },
};

function eventsOf(session: { subscribe: (cb: (event: AgentStreamEvent) => void) => () => void }) {
  const events: AgentStreamEvent[] = [];
  session.subscribe((event) => events.push(event));
  return events;
}

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("open models provider", () => {
  it("stays unavailable until a base URL is configured", async () => {
    const previous = process.env.OPENAI_BASE_URL;
    delete process.env.OPENAI_BASE_URL;
    try {
      const client = new OpenModelsAgentClient({ logger });
      expect(await client.isAvailable()).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.OPENAI_BASE_URL;
      else process.env.OPENAI_BASE_URL = previous;
    }
  });

  it("asks before a spoken terminal task and runs it only after allow", async () => {
    const ran: string[] = [];
    const client = new OpenModelsAgentClient({
      logger,
      runtimeSettings: runtime,
      runCommand: async (input) => {
        ran.push(input.command);
        input.onLine("ok");
        return 0;
      },
    });
    const session = await client.createSession({
      provider: "open-models",
      cwd: "/repo",
      modeId: "ask",
    });
    const events = eventsOf(session);
    await session.startTurn("run the tests");
    await settle();
    const permission = events.find((event) => event.type === "permission_requested");
    expect(
      permission && permission.type === "permission_requested" ? permission.request.title : "",
    ).toContain("npm test");
    expect(ran).toEqual([]);
    if (permission?.type !== "permission_requested") throw new Error("missing permission");
    await session.respondToPermission(permission.request.id, { behavior: "allow" });
    await settle();
    expect(ran).toEqual(["npm test"]);
    expect(events.some((event) => event.type === "turn_completed")).toBe(true);
  });

  it("does not run a destructive command that was denied", async () => {
    const ran: string[] = [];
    const client = new OpenModelsAgentClient({
      logger,
      runtimeSettings: runtime,
      runCommand: async (input) => {
        ran.push(input.command);
        return 0;
      },
    });
    const session = await client.createSession({
      provider: "open-models",
      cwd: "/repo",
      modeId: "auto",
    });
    const events = eventsOf(session);
    await session.startTurn("rm -rf dist");
    await settle();
    const permission = events.find((event) => event.type === "permission_requested");
    if (permission?.type !== "permission_requested") throw new Error("missing permission");
    await session.respondToPermission(permission.request.id, { behavior: "deny" });
    await settle();
    expect(ran).toEqual([]);
  });

  it("sends ordinary chat to the configured endpoint", async () => {
    const calls: string[] = [];
    const client = new OpenModelsAgentClient({
      logger,
      runtimeSettings: runtime,
      fetch: async (url) => {
        calls.push(url);
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({ choices: [{ message: { content: "Use npm test." } }] }),
        };
      },
    });
    const session = await client.createSession({ provider: "open-models", cwd: "/repo" });
    const events = eventsOf(session);
    await session.startTurn("why is the build red");
    await settle();
    expect(calls[0]).toBe("http://127.0.0.1:11434/v1/chat/completions");
    expect(
      events.some(
        (event) =>
          event.type === "timeline" &&
          event.item.type === "assistant_message" &&
          event.item.text.includes("npm test"),
      ),
    ).toBe(true);
  });
});
