import type { Query, SDKAssistantMessage, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";

import { createTestLogger } from "../../../../test-utils/test-logger.js";
import type { AgentStreamEvent } from "../../agent-sdk-types.js";
import { ClaudeAgentClient } from "./agent.js";

function scriptedGoalQuery(messages: SDKMessage[]) {
  const drained = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  async function* output() {
    yield* messages;
    drained.resolve();
    await closed.promise;
  }
  const query = Object.assign(output(), {
    close: vi.fn(() => closed.resolve()),
    interrupt: vi.fn(async () => undefined),
    supportedModels: vi.fn(async () => []),
    supportedCommands: vi.fn(async () => []),
  }) as unknown as Query;
  return { query, drained: drained.promise };
}

function goalAcknowledgement(text: string): SDKAssistantMessage {
  return {
    type: "assistant",
    uuid: "goal-ack",
    session_id: "goal-session",
    parent_tool_use_id: null,
    message: {
      model: "<synthetic>",
      content: [{ type: "text", text }],
    },
  } as SDKAssistantMessage;
}

test("an explicitly unbounded transferred goal retains canonical identity after native acknowledgement and restart", async () => {
  const objective = "Finish the original report";
  const { query } = scriptedGoalQuery([
    {
      type: "system",
      subtype: "init",
      session_id: "goal-session",
      model: "claude-haiku-4-5",
    } as SDKMessage,
    goalAcknowledgement(`Goal set: ${objective}`),
  ]);
  const queryFactory = vi.fn(() => query);
  const client = new ClaudeAgentClient({
    logger: createTestLogger(),
    queryFactory,
    resolveBinary: async () => "/test/claude",
  });
  const session = await client.createSession({
    provider: "claude",
    cwd: process.cwd(),
    model: "claude-haiku-4-5",
  });
  const plan = {
    id: "original-goal",
    revision: "intent-1",
    objective,
    tokenBudget: null,
    tokensUsed: 760,
    timeUsedSeconds: 12,
    nativeTokenBudget: null,
  };
  try {
    await session.restoreRecoveryGoal!(
      { plan, requestId: "dispatch", factory: false },
      async () => {},
    );
    const handle = JSON.parse(JSON.stringify(session.describePersistence()));
    expect(handle.metadata.nativeGoalRecovery).toMatchObject({
      version: 1,
      plan,
      nativeSessionId: "goal-session",
    });
    const resumed = await client.resumeSession(handle);
    try {
      expect(resumed.describePersistence()?.metadata?.nativeGoalRecovery).toEqual(
        handle.metadata.nativeGoalRecovery,
      );
      expect(await resumed.inspectRecoveryGoal?.()).toMatchObject({ kind: "not_recorded" });
      expect(queryFactory).toHaveBeenCalledTimes(1);
    } finally {
      await resumed.close();
    }
  } finally {
    await session.close();
  }
});

test("a finite transferred token budget is refused before starting a Claude query", async () => {
  const queryFactory = vi.fn();
  const client = new ClaudeAgentClient({
    logger: createTestLogger(),
    queryFactory,
    resolveBinary: async () => "/test/claude",
  });
  const session = await client.createSession({ provider: "claude", cwd: process.cwd() });
  try {
    await expect(
      session.restoreRecoveryGoal!(
        {
          plan: {
            id: "goal",
            revision: "1",
            objective: "Finish",
            tokenBudget: 1000,
            tokensUsed: 760,
            timeUsedSeconds: 12,
            nativeTokenBudget: 240,
          },
          requestId: "dispatch",
          factory: false,
        },
        async () => {},
      ),
    ).rejects.toThrow(/not checked/);
    expect(queryFactory).not.toHaveBeenCalled();
  } finally {
    await session.close();
  }
});

test("model-created native goal metadata survives restart without another query", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "claude-goal-metadata-"));
  const metadata = {
    type: "active_goal",
    session_id: "goal-session",
    uuid: "model-goal",
    value: {
      condition: "Finish the original product",
      iterations: 2,
      set_at: 1000,
      tokens_at_start: 42,
    },
  } as unknown as SDKMessage;
  const { query, drained } = scriptedGoalQuery([
    {
      type: "system",
      subtype: "init",
      session_id: "goal-session",
      model: "claude-haiku-4-5",
    } as SDKMessage,
    metadata,
    { ...metadata, session_id: "child-session" } as SDKMessage,
  ]);
  const queryFactory = vi.fn(() => query);
  const client = new ClaudeAgentClient({
    logger: createTestLogger(),
    queryFactory,
    resolveBinary: async () => "/test/claude",
  });
  const session = await client.createSession({
    provider: "claude",
    cwd: process.cwd(),
    model: "claude-haiku-4-5",
  });
  expect(await session.inspectRecoveryGoal?.()).toMatchObject({ kind: "none" });
  expect(session.hasUnsettledGoalWork?.()).toBe(false);
  expect(queryFactory).not.toHaveBeenCalled();
  try {
    await session.startTurn("A human request with no goal slash command");
    await drained;
    expect(session.id).toBe("goal-session");
    expect(session.hasUnsettledGoalWork?.()).toBe(true);
    expect(await session.inspectRecoveryGoal?.()).toMatchObject({
      kind: "not_recorded",
      evidence: { state: "present", objective: "Finish the original product", tokensAtStart: 42 },
    });
    const handle = session.describePersistence();
    if (!handle) throw new Error("Missing native goal persistence");
    const file = path.join(directory, "native-session.json");
    await writeFile(file, JSON.stringify(handle));
    const resumed = await client.resumeSession(JSON.parse(await readFile(file, "utf8")));
    try {
      expect(await resumed.inspectRecoveryGoal?.()).toMatchObject({
        kind: "not_recorded",
        evidence: { objective: "Finish the original product", iterations: 2 },
      });
      expect(queryFactory).toHaveBeenCalledTimes(1);
      expect(resumed.hasUnsettledGoalWork?.()).toBe(false);
    } finally {
      await resumed.close();
    }
  } finally {
    await session.close();
    expect(session.hasUnsettledGoalWork?.()).toBe(false);
    await rm(directory, { recursive: true, force: true });
  }
});

test.each([
  {
    name: "synthetic command output",
    message: goalAcknowledgement("Goal set: Create the proof file"),
  },
  {
    name: "local command output",
    message: {
      type: "system",
      subtype: "local_command_output",
      content: "Goal set: Create the proof file",
      uuid: "goal-ack",
      session_id: "goal-session",
    } satisfies SDKMessage,
  },
])(
  "$name acknowledges a native goal before its file-producing work finishes",
  async ({ message }) => {
    const { query, drained } = scriptedGoalQuery([
      {
        type: "system",
        subtype: "init",
        session_id: "goal-session",
        model: "claude-haiku-4-5",
      } as SDKMessage,
      message,
    ]);
    const client = new ClaudeAgentClient({
      logger: createTestLogger(),
      queryFactory: () => query,
      resolveBinary: async () => "/test/claude",
    });
    const session = await client.createSession({ provider: "claude", cwd: process.cwd() });
    const events: AgentStreamEvent[] = [];
    const handler = session.tryHandleOutOfBand?.("/goal Create the proof file");
    expect(handler).not.toBeNull();
    let acknowledged = false;
    const pending = handler!.run({ emit: (event) => events.push(event) }).then(
      () => {
        acknowledged = true;
        return true;
      },
      () => false,
    );
    try {
      await drained;
      await Promise.resolve();
      expect(acknowledged).toBe(true);
      await expect(pending).resolves.toBe(true);
      expect(session.id).toBe("goal-session");
      expect(events).toEqual([
        {
          type: "timeline",
          provider: "claude",
          item: {
            type: "assistant_message",
            text: "Goal set: Create the proof file\n\n",
          },
        },
      ]);
    } finally {
      await session.close();
    }
  },
);

test("keeps goal work visible through completion when only a result acknowledges it", async () => {
  const { query, drained } = scriptedGoalQuery([
    {
      type: "assistant",
      uuid: "goal-work",
      session_id: "goal-session",
      parent_tool_use_id: null,
      message: {
        model: "claude-haiku-4-5",
        content: [{ type: "text", text: "Created the proof file" }],
      },
    } as SDKMessage,
    {
      type: "result",
      subtype: "success",
      result: "Created the proof file",
      session_id: "goal-session",
      usage: { input_tokens: 1, output_tokens: 1 },
      total_cost_usd: 0,
    } as SDKMessage,
  ]);
  const client = new ClaudeAgentClient({
    logger: createTestLogger(),
    queryFactory: () => query,
    resolveBinary: async () => "/test/claude",
  });
  const session = await client.createSession({ provider: "claude", cwd: process.cwd() });
  const events: AgentStreamEvent[] = [];
  session.subscribe((event) => events.push(event));
  const handler = session.tryHandleOutOfBand?.("/goal Create the proof file");
  const pending = handler!.run({ emit: (event) => events.push(event) });
  try {
    await drained;
    await pending;
    expect(
      events.filter((event) => event.type.startsWith("turn_")).map((event) => event.type),
    ).toEqual(["turn_started", "turn_completed"]);
  } finally {
    await session.close();
  }
});

test("closing a session immediately rejects an unacknowledged goal", async () => {
  const { query, drained } = scriptedGoalQuery([]);
  const client = new ClaudeAgentClient({
    logger: createTestLogger(),
    queryFactory: () => query,
    resolveBinary: async () => "/test/claude",
  });
  const session = await client.createSession({ provider: "claude", cwd: process.cwd() });
  const handler = session.tryHandleOutOfBand?.("/goal Create the proof file");
  let outcome: unknown = null;
  const pending = handler!.run({ emit: () => undefined }).then(
    () => {
      outcome = "accepted";
      return outcome;
    },
    (error: unknown) => {
      outcome = error;
      return outcome;
    },
  );
  await drained;
  await session.close();
  await Promise.resolve();
  expect(outcome).toEqual(new Error("Claude session is closed"));
  await expect(pending).resolves.toEqual(new Error("Claude session is closed"));
});

test.each([
  { name: "another objective", message: goalAcknowledgement("Goal set: Another objective") },
  {
    name: "model prose",
    message: {
      ...goalAcknowledgement("Goal set: Create the proof file"),
      message: {
        ...goalAcknowledgement("Goal set: Create the proof file").message,
        model: "claude-haiku-4-5",
      },
    },
  },
  {
    name: "a subagent",
    message: {
      ...goalAcknowledgement("Goal set: Create the proof file"),
      parent_tool_use_id: "child-tool",
    },
  },
])("does not accept $name as the requested native goal acknowledgement", async ({ message }) => {
  const { query, drained } = scriptedGoalQuery([message]);
  const client = new ClaudeAgentClient({
    logger: createTestLogger(),
    queryFactory: () => query,
    resolveBinary: async () => "/test/claude",
  });
  const session = await client.createSession({ provider: "claude", cwd: process.cwd() });
  let acknowledged = false;
  const pending = session.tryHandleOutOfBand!("/goal Create the proof file")!
    .run({ emit: () => undefined })
    .then(
      () => {
        acknowledged = true;
        return true;
      },
      () => false,
    );
  try {
    await drained;
    await Promise.resolve();
    expect(acknowledged).toBe(false);
  } finally {
    await session.close();
  }
  await expect(pending).resolves.toBe(false);
});
