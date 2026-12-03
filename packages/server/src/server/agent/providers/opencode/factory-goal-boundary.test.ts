import { expect, test, vi } from "vitest";

import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { OpenCodeAgentClient } from "../opencode-agent.js";
import { TestOpenCodeClient, TestOpenCodeHarness } from "./test-utils/test-opencode-harness.js";

test("OpenCode receives Factory and station goals as prompt context in its native session", async () => {
  const runtime = new TestOpenCodeHarness();
  const fake = new TestOpenCodeClient();
  runtime.enqueueClient(fake);
  const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
    serverManager: runtime,
    createClient: runtime.createClient,
  });
  const session = await client.createSession({
    provider: "opencode",
    cwd: "/workspace/repo",
    model: "openai/test-model",
  });
  const goal = "Factory goal: Repair the PR without changing the public API.";
  const stationGoal = "Check goal:\n\nReview the diff and record independent findings.";
  const firstPrompt = `${goal}\n\n${stationGoal}\n\nReturn the required review receipt.`;
  try {
    await session.startTurn(firstPrompt);
    await vi.waitFor(() => expect(fake.calls.sessionPromptAsync).toHaveLength(1));
    expect(fake.calls.sessionPromptAsync[0]).toEqual(
      expect.objectContaining({
        sessionID: "session-1",
        directory: "/workspace/repo",
        model: { providerID: "openai", modelID: "test-model" },
        parts: [{ type: "text", text: firstPrompt }],
      }),
    );
  } finally {
    await session.close();
  }
});
