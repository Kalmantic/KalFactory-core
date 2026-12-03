import { setImmediate as tick } from "node:timers/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import { AgentManager } from "./agent-manager.js";
import { AgentStorage } from "./agent-storage.js";

async function fixture(secondFailure?: string) {
  const cwd = await mkdtemp(path.join(tmpdir(), "openkals-retry-start-ack-"));
  let release!: () => void;
  const allowed = new Promise<void>((done) => {
    release = done;
  });
  const clients = createTestAgentClients();
  const create = clients.codex!.createSession.bind(clients.codex!);
  clients.codex!.createSession = async (...args) => {
    const session = await create(...args),
      start = session.startTurn.bind(session);
    let attempts = 0;
    session.startTurn = async (...params) => {
      if (attempts++ === 0) throw new Error("Usage limit reached");
      await allowed;
      if (secondFailure !== undefined) throw new Error(secondFailure);
      return start(...params);
    };
    return session;
  };
  const storage = new AgentStorage(path.join(cwd, "agents"), createTestLogger());
  const manager = new AgentManager({ clients, registry: storage, logger: createTestLogger() });
  const agent = await manager.createAgent(
    { provider: "codex", cwd, model: "gpt-6-luna", modeId: "full-access" },
    undefined,
    { workspaceId: undefined },
  );
  await expect(
    manager.runAgent(agent.id, "First request", { clientMessageId: "first-request" }),
  ).rejects.toThrow("Usage limit reached");
  return {
    agent,
    manager,
    release,
    async dispose() {
      release();
      await manager.closeAgent(agent.id).catch(() => undefined);
      await manager.flush();
      await storage.flush();
      await rm(cwd, { recursive: true, force: true });
    },
  };
}

test("after a failed turn, startup waits for the new provider acknowledgement", async () => {
  const f = await fixture();
  let running: Promise<unknown> | undefined;
  try {
    running = f.manager.runAgent(f.agent.id, "Return schema-valid JSON.", {
      clientMessageId: "next-request",
    });
    let outcome: string | undefined;
    const acknowledged = f.manager.waitForAgentRunStart(f.agent.id);
    const observed = acknowledged.then(
      () => {
        outcome = "acknowledged";
        return outcome;
      },
      () => {
        outcome = "rejected";
        return outcome;
      },
    );
    await tick();
    expect(outcome).toBeUndefined();
    f.release();
    await expect(acknowledged).resolves.toBeUndefined();
    await running;
    await observed;
    expect(outcome).toBe("acknowledged");
  } finally {
    f.release();
    await running?.catch(() => undefined);
    await f.dispose();
  }
});

test.each(["New provider startup failure", ""])(
  "a new startup failure remains actionable (%j)",
  async (failureText) => {
    const f = await fixture(failureText);
    let running: Promise<unknown> | undefined;
    try {
      running = f.manager.runAgent(f.agent.id, "Second request", {
        clientMessageId: "second-request",
      });
      const runFailure = expect(running).rejects.toThrow(failureText);
      const startup = f.manager.waitForAgentRunStart(f.agent.id);
      const startupFailure = expect(startup).rejects.toThrow(failureText || "Failed to start turn");
      await tick();
      f.release();
      await Promise.all([runFailure, startupFailure]);
      expect(f.manager.getAgent(f.agent.id)?.lifecycle).toBe("error");
    } finally {
      f.release();
      await running?.catch(() => undefined);
      await f.dispose();
    }
  },
);
