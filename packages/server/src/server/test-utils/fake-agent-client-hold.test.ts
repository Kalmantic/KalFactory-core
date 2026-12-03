import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";

import { createTestAgentClients } from "./fake-agent-client.js";
import type { AgentStreamEvent } from "../agent/agent-sdk-types.js";

test("an opt-in held fake turn is canceled by interrupt and releases the session", async () => {
  let held = 0;
  const client = createTestAgentClients({
    holdTurnAfterStart(prompt) {
      if (held !== 0 || prompt !== "hold Discovery") return false;
      held += 1;
      return true;
    },
  }).opencode;
  if (!client) throw new Error("OpenCode fake client is missing");
  const session = await client.createSession({ provider: "opencode", cwd: tmpdir() });
  if (!session.id) throw new Error("Fake session has no ID");
  const events: AgentStreamEvent[] = [];
  const unsubscribe = session.subscribe((event) => events.push(event));
  try {
    await session.startTurn("hold Discovery");
    await vi.waitFor(() => {
      expect(events.map((event) => event.type)).toEqual(["thread_started", "turn_started"]);
    });
    await session.interrupt();
    await vi.waitFor(() => {
      expect(events.map((event) => event.type)).toEqual([
        "thread_started",
        "turn_started",
        "turn_canceled",
      ]);
    });
    await session.startTurn("resume Discovery");
    await vi.waitFor(() => {
      expect(events.some((event) => event.type === "turn_completed")).toBe(true);
    });
    expect(held).toBe(1);
    expect(events.filter((event) => event.type === "turn_canceled")).toHaveLength(1);
  } finally {
    await session.interrupt();
    unsubscribe();
    await session.close();
    await rm(
      path.join(tmpdir(), "openkals-fake-provider-history", "opencode", `${session.id}.jsonl`),
      {
        force: true,
      },
    );
  }
});
