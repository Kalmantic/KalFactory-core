import type { DirectProviderRuntime, DirectSession } from "@openkals/server";
import { describe, expect, it, vi } from "vitest";
import { createDirectPorts } from "./direct.js";
import { consultHealer } from "./healer.js";
import type { RunHealth, RunRef } from "./types.js";

const run: RunRef = {
  factoryId: "factory_a",
  cwd: "/p/a",
  workspaceId: null,
  name: "greeting",
  status: "running",
  lastActivityAt: null,
};

const health: RunHealth = {
  factoryId: "factory_a",
  revision: 1,
  activityRevision: 1,
  status: "running",
  engineAttached: false,
  decision: null,
  failure: null,
  stations: [],
  providerOptions: [],
  observedAt: "2026-11-10T00:00:00Z",
};

function fakeRuntime(answers: string[]) {
  const session = {
    ask: vi.fn(async () => ({ text: answers.shift() ?? null, problem: null })),
    close: vi.fn(async () => {}),
  } satisfies DirectSession;
  const runtime = {
    survey: vi.fn(async () => []),
    open: vi.fn(async () => session),
  } satisfies DirectProviderRuntime;
  return { runtime, session };
}

describe("direct healer ports", () => {
  it("runs one consultation in the run's folder, asks once more for unreadable JSON, then ends it", async () => {
    const { runtime, session } = fakeRuntime([
      "I think the engine detached.",
      '{"cause":"Detached engine.","action":"resume","stationId":null,"steerText":null,"userMessage":"Medic resumes the run.","confidence":"high"}',
    ]);
    const outcome = await consultHealer(
      createDirectPorts(runtime),
      run,
      { provider: "claude", model: "claude-haiku-4-5", modeId: "plan" },
      { run, health, symptom: null, tried: [], ledger: [], requested: false },
    );
    expect(runtime.open).toHaveBeenCalledWith({
      provider: "claude",
      cwd: "/p/a",
      model: "claude-haiku-4-5",
      modeId: "plan",
      title: "Healer · greeting",
    });
    expect(session.ask).toHaveBeenCalledTimes(2);
    expect(outcome.verdict?.action).toBe("resume");
    expect(outcome.agentId).toBe("direct:1");
    expect(session.close).toHaveBeenCalledTimes(1);
  });

  it("ends the session even when the provider fails mid-answer", async () => {
    const { runtime, session } = fakeRuntime([]);
    session.ask.mockRejectedValueOnce(new Error("CLI exited"));
    await expect(
      consultHealer(
        createDirectPorts(runtime),
        run,
        { provider: "claude", model: "claude-haiku-4-5", modeId: "plan" },
        { run, health, symptom: null, tried: [], ledger: [], requested: false },
      ),
    ).rejects.toThrow("CLI exited");
    expect(session.close).toHaveBeenCalledTimes(1);
  });
});
