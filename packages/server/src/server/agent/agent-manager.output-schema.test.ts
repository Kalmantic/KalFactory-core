import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { AgentManager } from "./agent-manager.js";
import { AgentStorage } from "./agent-storage.js";
import { FileAgentTimelineStore } from "./file-agent-timeline-store.js";
import { startAgentRun } from "./agent-prompt.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import { createTestLogger } from "../../test-utils/test-logger.js";

test("steering retains the active turn's format and cannot replace it without a new turn", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "openfactory-output-steer-"));
  const logger = createTestLogger();
  const clients = createTestAgentClients({ holdTurnAfterStart: () => true });
  const create = clients.codex!.createSession.bind(clients.codex!);
  let steers = 0;
  clients.codex!.createSession = async (...args) => {
    const session = await create(...args);
    session.steerActiveTurn = async () => {
      steers++;
      return { status: "accepted" };
    };
    return session;
  };
  const manager = new AgentManager({
    clients,
    registry: new AgentStorage(path.join(root, "agents"), logger),
    durableTimelineStore: new FileAgentTimelineStore(path.join(root, "timelines")),
    logger,
  });
  try {
    const agent = await manager.createAgent(
      { provider: "codex", cwd: root, model: "gpt-6-luna" },
      undefined,
      { openkalsTools: "none" },
    );
    const outputSchema = { type: "object", properties: { verdict: { type: "string" } } };
    await startAgentRun(manager, agent.id, "Review", logger, {
      runOptions: { clientMessageId: "work", outputSchema },
    });
    await manager.waitForAgentRunStart(agent.id);
    expect(
      await manager.steerAgentRun(agent.id, "Retain the review scope", {
        clientMessageId: "steer",
      }),
    ).toEqual({ status: "accepted" });
    const rows = await manager.getTimelineRows(agent.id);
    expect(
      rows.find(({ item }) => item.type === "user_message" && item.clientMessageId === "steer")
        ?.item,
    ).toMatchObject({ outputSchema });
    expect(
      await manager.steerAgentRun(agent.id, "Change format", {
        clientMessageId: "different-format",
        outputSchema: { type: "object" },
      }),
    ).toEqual({ status: "unavailable" });
    expect(steers).toBe(1);
  } finally {
    for (const agent of manager.listAgents()) await manager.closeAgent(agent.id);
    await manager.flushForShutdown();
    await rm(root, { recursive: true, force: true });
  }
});
