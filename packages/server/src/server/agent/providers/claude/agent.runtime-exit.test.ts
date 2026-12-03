import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import type {
  Options,
  Query,
  SpawnOptions as ClaudeSpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, test, vi } from "vitest";

import { createTestLogger } from "../../../../test-utils/test-logger.js";
import * as spawnUtils from "../../../../utils/spawn.js";
import type { AgentStreamEvent } from "../../agent-sdk-types.js";
import { ClaudeAgentClient } from "./agent.js";
import type { ClaudeQueryInput } from "./query.js";

interface QueryMockOptions {
  // Runs while the session retires this query, modelling a process that dies as
  // part of the retirement handshake.
  onReturn?: () => void;
  // Awaited once the scripted events run out, so the query stays open the way a
  // real one does. Resolving it with a value delivers one more event.
  tail?: Promise<unknown>;
}

function createQueryMock(events: unknown[], options: QueryMockOptions = {}): Query {
  let index = 0;
  return {
    next: vi.fn(async () => {
      if (index < events.length) {
        return { done: false, value: events[index++] };
      }
      const late = await options.tail;
      if (late !== undefined) {
        options.tail = undefined;
        return { done: false, value: late };
      }
      return { done: true, value: undefined };
    }),
    return: vi.fn(async () => {
      options.onReturn?.();
      return { done: true, value: undefined };
    }),
    interrupt: vi.fn(async () => undefined),
    close: vi.fn(() => undefined),
    setPermissionMode: vi.fn(async () => undefined),
    setModel: vi.fn(async () => undefined),
    supportedModels: vi.fn(async () => [{ value: "opus", displayName: "Opus" }]),
    supportedCommands: vi.fn(async () => []),
    rewindFiles: vi.fn(async () => ({ canRewind: true })),
    [Symbol.asyncIterator]() {
      return this;
    },
  } as Query;
}

function createChildProcessStub(): ChildProcess & { killSignals: (NodeJS.Signals | number)[] } {
  const child = new EventEmitter() as ChildProcess & {
    killSignals: (NodeJS.Signals | number)[];
  };
  child.stderr = new EventEmitter() as ChildProcess["stderr"];
  child.killSignals = [];
  // A real child dies when signalled; without this the teardown path waits out
  // its full graceful + force timeout on every test.
  child.kill = ((signal?: NodeJS.Signals | number) => {
    child.killSignals.push(signal ?? "SIGTERM");
    child.emit("exit", null, typeof signal === "string" ? signal : "SIGTERM");
    return true;
  }) as ChildProcess["kill"];
  return child;
}

const COMPLETED_TURN_EVENTS = [
  {
    type: "system",
    subtype: "init",
    session_id: "claude-runtime-exit-session",
    permissionMode: "default",
    model: "opus",
  },
  { type: "assistant", message: { content: "SPAWNED" } },
  {
    type: "result",
    subtype: "success",
    usage: { input_tokens: 1, cache_read_input_tokens: 0, output_tokens: 1 },
    total_cost_usd: 0,
  },
];

const RUNNING_WORKFLOW_TURN_EVENTS = [
  COMPLETED_TURN_EVENTS[0],
  {
    type: "assistant",
    message: {
      content: [
        {
          type: "tool_use",
          id: "toolu_workflow",
          name: "Workflow",
          input: { workflow: "spec" },
        },
      ],
    },
  },
  {
    type: "system",
    subtype: "task_started",
    task_id: "wf-1",
    tool_use_id: "toolu_workflow",
    task_type: "local_workflow",
    description: "Run the spec workflow",
  },
  {
    type: "system",
    subtype: "task_updated",
    task_id: "wf-1",
    patch: { status: "running", is_backgrounded: true },
  },
  COMPLETED_TURN_EVENTS[2],
];

const MISSING_RESUMED_CONVERSATION_RESULT = {
  type: "result",
  subtype: "error_during_execution",
  errors: ["No conversation found with session ID: claude-runtime-exit-session"],
};

const SPAWN_OPTIONS: ClaudeSpawnOptions = {
  command: "node",
  args: ["claude.js"],
  cwd: process.cwd(),
  env: {},
  signal: new AbortController().signal,
};

function createResultTestSession(events: unknown[], options: QueryMockOptions = {}) {
  const client = new ClaudeAgentClient({
    logger: createTestLogger(),
    resolveBinary: async () => "/test/claude/bin",
    queryFactory: () =>
      createQueryMock(
        [
          {
            type: "system",
            subtype: "init",
            session_id: "quota-session",
            permissionMode: "default",
            model: "claude-haiku-4-5",
          },
          ...events,
        ],
        { tail: new Promise(() => {}), ...options },
      ),
  });
  return client.createSession({
    provider: "claude",
    cwd: process.cwd(),
    model: "claude-haiku-4-5",
  });
}

describe("Claude runtime exit", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test.each([
    {
      nativeError: "rate_limit",
      text: "You've hit your limit · resets 3pm",
      code: "usageLimitExceeded",
    },
    {
      nativeError: "billing_error",
      text: "Credit balance is too low",
      code: "insufficientCredits",
    },
    {
      nativeError: "authentication_failed",
      text: "Please log in again",
      code: "authentication_failed",
    },
  ])(
    "an SDK result flagged as an error cannot complete $nativeError",
    async ({ nativeError, text, code }) => {
      const session = await createResultTestSession([
        { type: "assistant", error: nativeError, message: { content: [{ type: "text", text }] } },
        {
          type: "result",
          subtype: "success",
          is_error: true,
          result: text,
          usage: { input_tokens: 0, output_tokens: 0 },
          total_cost_usd: 0,
        },
      ]);
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));
      try {
        await expect(session.run("Continue the existing task")).rejects.toThrow(text);
        expect(events.filter((event) => event.type === "turn_failed")).toEqual([
          expect.objectContaining({ code, error: text }),
        ]);
        expect(events.filter((event) => event.type === "turn_completed")).toEqual([]);
      } finally {
        await session.close();
      }
    },
  );

  test("a recovered API retry and ordinary quota discussion still complete successfully", async () => {
    const session = await createResultTestSession([
      {
        type: "assistant",
        error: "rate_limit",
        message: { content: [{ type: "text", text: "Rate limit reached" }] },
      },
      {
        type: "assistant",
        message: {
          content: [
            { type: "text", text: "The test fixture says quota exceeded; I fixed its parser." },
          ],
        },
      },
      { type: "result", subtype: "success", is_error: false, result: "Done", total_cost_usd: 0 },
    ]);
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    try {
      await session.run("Fix the parser");
      expect(events.filter((event) => event.type === "turn_failed")).toEqual([]);
      expect(events.filter((event) => event.type === "turn_completed")).toHaveLength(1);
    } finally {
      await session.close();
    }
  });

  test("a failed result without result text retains the provider's quota cause", async () => {
    const session = await createResultTestSession([
      {
        type: "assistant",
        error: "rate_limit",
        message: { content: [{ type: "text", text: "Usage limit reached" }] },
      },
      {
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        errors: [],
        total_cost_usd: 0,
      },
    ]);
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    try {
      await expect(session.run("Keep working")).rejects.toThrow("Usage limit reached");
      expect(events.find((event) => event.type === "turn_failed")).toMatchObject({
        code: "usageLimitExceeded",
        error: "Usage limit reached",
      });
    } finally {
      await session.close();
    }
  });

  test.each([
    { terminal_reason: "budget_exhausted", code: "sessionBudgetExceeded" },
    { terminal_reason: "max_turns", code: "sessionBudgetExceeded" },
    {
      terminal_reason: "structured_output_retry_exhausted",
      code: "error_max_structured_output_retries",
    },
    { terminal_reason: "prompt_too_long", code: "contextWindowExceeded" },
  ])("$terminal_reason stops cannot become quota switches", async ({ terminal_reason, code }) => {
    const session = await createResultTestSession([
      {
        type: "assistant",
        error: "rate_limit",
        message: { content: [{ type: "text", text: "Rate limit reached" }] },
      },
      {
        type: "result",
        subtype: "success",
        is_error: true,
        terminal_reason,
        result: "Earlier attempt: rate limit reached",
        total_cost_usd: 0,
      },
    ]);
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    try {
      await expect(session.run("Bounded task")).rejects.toThrow("Earlier attempt");
      expect(events.find((event) => event.type === "turn_failed")).toMatchObject({ code });
    } finally {
      await session.close();
    }
  });

  test.each(["error_max_budget_usd", "error_max_turns"])(
    "%s cannot inherit a previous quota recovery code",
    async (subtype) => {
      const session = await createResultTestSession([
        {
          type: "assistant",
          error: "rate_limit",
          message: { content: [{ type: "text", text: "Rate limit reached" }] },
        },
        {
          type: "result",
          subtype,
          is_error: true,
          errors: ["User session budget exhausted"],
          total_cost_usd: 0,
        },
      ]);
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));
      try {
        await expect(session.run("Bounded task")).rejects.toThrow("User session budget exhausted");
        expect(events.find((event) => event.type === "turn_failed")).toMatchObject({
          code: "sessionBudgetExceeded",
        });
        expect(events.filter((event) => event.type === "turn_completed")).toEqual([]);
      } finally {
        await session.close();
      }
    },
  );

  test("a flagged native goal result rejects rather than acknowledging a successful goal", async () => {
    const session = await createResultTestSession([
      {
        type: "result",
        subtype: "success",
        is_error: true,
        result: "Usage limit reached",
        total_cost_usd: 0,
      },
    ]);
    try {
      const handler = session.tryHandleOutOfBand?.("/goal Finish the existing task");
      expect(handler).not.toBeNull();
      await expect(handler!.run({ emit: () => {} })).rejects.toThrow("Usage limit reached");
    } finally {
      await session.close();
    }
  });

  test("an API failure code cannot leak into the next turn", async () => {
    let release: (message: unknown) => void = () => {};
    const tail = new Promise<unknown>((resolve) => {
      release = resolve;
    });
    const session = await createResultTestSession(
      [
        {
          type: "assistant",
          error: "rate_limit",
          message: { content: [{ type: "text", text: "Rate limit reached" }] },
        },
        {
          type: "result",
          subtype: "success",
          is_error: true,
          result: "Rate limit reached",
          total_cost_usd: 0,
        },
      ],
      { tail },
    );
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    try {
      await expect(session.run("First task")).rejects.toThrow("Rate limit reached");
      const second = session.run("New task");
      const rejected = expect(second).rejects.toThrow("A different failure");
      release({
        type: "result",
        subtype: "success",
        is_error: true,
        result: "A different failure",
        total_cost_usd: 0,
      });
      await rejected;
      const failures = events.filter((event) => event.type === "turn_failed");
      expect(failures).toHaveLength(2);
      expect(failures[0]).toMatchObject({ code: "usageLimitExceeded" });
      expect(failures[1]).not.toHaveProperty("code");
    } finally {
      await session.close();
    }
  });

  test("a process death rejects a pending native goal with its exit diagnostic", async () => {
    let capturedOptions: Options | undefined;
    const queryFactory = vi.fn(({ options }: ClaudeQueryInput) => {
      capturedOptions = options;
      return createQueryMock([], { tail: new Promise(() => {}) });
    });
    const child = createChildProcessStub();
    vi.spyOn(spawnUtils, "spawnProcess").mockReturnValue(child);
    const client = new ClaudeAgentClient({
      logger: createTestLogger(),
      queryFactory,
      resolveBinary: async () => "/test/claude/bin",
    });
    const session = await client.createSession({ provider: "claude", cwd: process.cwd() });
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    try {
      const handler = session.tryHandleOutOfBand?.("/goal Return JSON");
      expect(handler).not.toBeNull();
      const rejected = expect(handler!.run({ emit: () => {} })).rejects.toThrow("SIGKILL");
      await vi.waitFor(() => expect(capturedOptions?.spawnClaudeCodeProcess).toBeDefined());
      capturedOptions?.spawnClaudeCodeProcess?.(SPAWN_OPTIONS);
      child.emit("exit", null, "SIGKILL");
      await rejected;
      expect(events.filter((event) => event.type === "turn_failed")).toEqual([
        expect.objectContaining({ error: expect.stringContaining("SIGKILL") }),
      ]);
      expect(events.filter((event) => event.type === "turn_completed")).toEqual([]);
    } finally {
      await session.close();
    }
  });

  test("a goal query failure preserves its cause instead of waiting for the goal timeout", async () => {
    let rejectStream!: (error: Error) => void;
    const tail = new Promise<never>((_resolve, reject) => {
      rejectStream = reject;
    });
    const queryFactory = vi.fn(() => createQueryMock([], { tail }));
    const client = new ClaudeAgentClient({
      logger: createTestLogger(),
      queryFactory,
      resolveBinary: async () => "/test/claude/bin",
    });
    const session = await client.createSession({ provider: "claude", cwd: process.cwd() });
    try {
      const handler = session.tryHandleOutOfBand?.("/goal Return JSON");
      expect(handler).not.toBeNull();
      const rejected = expect(handler!.run({ emit: () => {} })).rejects.toThrow(
        "Goal transport closed",
      );
      await vi.waitFor(() => expect(queryFactory).toHaveBeenCalledOnce());
      rejectStream(new Error("Goal transport closed"));
      await rejected;
    } finally {
      await session.close();
    }
  });

  test("reports a turn failure when the process dies while the session is idle", async () => {
    let capturedOptions: Options | undefined;
    const queryFactory = vi.fn(({ options }: ClaudeQueryInput) => {
      capturedOptions = options;
      return createQueryMock(COMPLETED_TURN_EVENTS);
    });
    const child = createChildProcessStub();
    vi.spyOn(spawnUtils, "spawnProcess").mockReturnValue(child);
    const client = new ClaudeAgentClient({
      logger: createTestLogger(),
      queryFactory,
      resolveBinary: async () => "/test/claude/bin",
    });
    const session = await client.createSession({ provider: "claude", cwd: process.cwd() });

    try {
      await session.run("start a background shell");
      capturedOptions?.spawnClaudeCodeProcess?.(SPAWN_OPTIONS);

      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));

      child.emit("exit", 1, null);

      const failure = events.find((event) => event.type === "turn_failed");
      expect(failure).toBeDefined();
      expect(failure && "error" in failure ? failure.error : "").toBe(
        "Claude stopped unexpectedly (exit code 1).",
      );
    } finally {
      await session.close();
    }
  });

  test("fails a running workflow when its idle Claude runtime exits", async () => {
    let capturedOptions: Options | undefined;
    const queryFactory = vi.fn(({ options }: ClaudeQueryInput) => {
      capturedOptions = options;
      return createQueryMock(RUNNING_WORKFLOW_TURN_EVENTS);
    });
    const child = createChildProcessStub();
    vi.spyOn(spawnUtils, "spawnProcess").mockReturnValue(child);
    const client = new ClaudeAgentClient({
      logger: createTestLogger(),
      queryFactory,
      resolveBinary: async () => "/test/claude/bin",
    });
    const session = await client.createSession({ provider: "claude", cwd: process.cwd() });
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    try {
      await session.run("run a workflow in the background");
      capturedOptions?.spawnClaudeCodeProcess?.(SPAWN_OPTIONS);
      child.emit("exit", 1, null);

      const workflowUpserts = events
        .filter((event) => event.type === "provider_subagent")
        .map((event) => event.event)
        .filter((event) => event.type === "upsert" && event.id === "toolu_workflow");
      expect(workflowUpserts[0]).toMatchObject({ title: "Workflow", status: "running" });
      expect(workflowUpserts.at(-1)).toMatchObject({ status: "failed" });
    } finally {
      await session.close();
    }
  });

  test("stays quiet when the process exits during an intentional teardown", async () => {
    let capturedOptions: Options | undefined;
    const queryFactory = vi.fn(({ options }: ClaudeQueryInput) => {
      capturedOptions = options;
      return createQueryMock(COMPLETED_TURN_EVENTS);
    });
    const child = createChildProcessStub();
    vi.spyOn(spawnUtils, "spawnProcess").mockReturnValue(child);
    const client = new ClaudeAgentClient({
      logger: createTestLogger(),
      queryFactory,
      resolveBinary: async () => "/test/claude/bin",
    });
    const session = await client.createSession({ provider: "claude", cwd: process.cwd() });

    await session.run("start a background shell");
    capturedOptions?.spawnClaudeCodeProcess?.(SPAWN_OPTIONS);

    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    await session.close();
    child.emit("exit", 0, null);

    expect(events.some((event) => event.type === "turn_failed")).toBe(false);
  });

  test("stays quiet when a query restart retires the process", async () => {
    let capturedOptions: Options | undefined;
    const child = createChildProcessStub();
    const queryFactory = vi.fn(({ options }: ClaudeQueryInput) => {
      capturedOptions = options;
      // A real query stays open between turns, so hold it open; the process
      // dies when the session retires it, as ending its stdin does in practice.
      return createQueryMock(RUNNING_WORKFLOW_TURN_EVENTS, {
        tail: new Promise<never>(() => undefined),
        onReturn: () => child.emit("exit", 0, null),
      });
    });
    vi.spyOn(spawnUtils, "spawnProcess").mockReturnValue(child);
    const client = new ClaudeAgentClient({
      logger: createTestLogger(),
      queryFactory,
      resolveBinary: async () => "/test/claude/bin",
    });
    const session = await client.createSession({ provider: "claude", cwd: process.cwd() });

    try {
      await session.run("first turn");
      capturedOptions?.spawnClaudeCodeProcess?.(SPAWN_OPTIONS);

      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));

      // Restarts the query on the next call, which retires the current process
      // while no turn is running.
      await session.setThinkingOption(null);
      await session.listCommands();

      expect(events.some((event) => event.type === "turn_failed")).toBe(false);
      expect(events).toContainEqual({
        type: "provider_subagent",
        provider: "claude",
        event: { type: "upsert", id: "toolu_workflow", status: "failed" },
      });
    } finally {
      await session.close();
    }
  });

  test("tree-kills the retired process when the resumed conversation is gone", async () => {
    let capturedOptions: Options | undefined;
    let deliverMissingConversation: ((event: unknown) => void) | undefined;
    // A single query throughout, so the only path that can kill the child is the
    // missing-conversation recovery — not the restart path in ensureQuery().
    const queryFactory = vi.fn(({ options }: ClaudeQueryInput) => {
      capturedOptions = options;
      return createQueryMock(COMPLETED_TURN_EVENTS, {
        tail: new Promise<unknown>((resolve) => {
          deliverMissingConversation = resolve;
        }),
      });
    });
    const child = createChildProcessStub();
    vi.spyOn(spawnUtils, "spawnProcess").mockReturnValue(child);
    const client = new ClaudeAgentClient({
      logger: createTestLogger(),
      queryFactory,
      resolveBinary: async () => "/test/claude/bin",
    });
    const session = await client.createSession({ provider: "claude", cwd: process.cwd() });

    try {
      // Establishes the claude session id the next result fails to resume.
      await session.run("first turn");
      capturedOptions?.spawnClaudeCodeProcess?.(SPAWN_OPTIONS);

      deliverMissingConversation?.(MISSING_RESUMED_CONVERSATION_RESULT);

      // MCP children of the retired process outlive it unless the tree is killed.
      await vi.waitFor(() => expect(child.killSignals.length).toBeGreaterThan(0));
      expect(queryFactory).toHaveBeenCalledTimes(1);
    } finally {
      await session.close();
    }
  });

  test("leaves a mid-turn crash to the query pump", async () => {
    let rejectStream: ((error: Error) => void) | undefined;
    const tail = new Promise<never>((_resolve, reject) => {
      rejectStream = reject;
    });
    let capturedOptions: Options | undefined;
    const queryFactory = vi.fn(({ options }: ClaudeQueryInput) => {
      capturedOptions = options;
      return createQueryMock(COMPLETED_TURN_EVENTS.slice(0, 2), { tail });
    });
    const child = createChildProcessStub();
    vi.spyOn(spawnUtils, "spawnProcess").mockReturnValue(child);
    const client = new ClaudeAgentClient({
      logger: createTestLogger(),
      queryFactory,
      resolveBinary: async () => "/test/claude/bin",
    });
    const session = await client.createSession({ provider: "claude", cwd: process.cwd() });

    try {
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));
      const turn = session.run("start a background shell");
      await vi.waitFor(() => expect(capturedOptions?.spawnClaudeCodeProcess).toBeDefined());
      capturedOptions?.spawnClaudeCodeProcess?.(SPAWN_OPTIONS);

      child.emit("exit", 1, null);
      rejectStream?.(new Error("Claude Code process exited with code 1"));
      await expect(turn).rejects.toThrow("exited with code 1");

      const failures = events.filter((event) => event.type === "turn_failed");
      expect(failures).toHaveLength(1);
      expect(failures[0] && "error" in failures[0] ? failures[0].error : "").toContain(
        "exited with code 1",
      );
    } finally {
      await session.close();
    }
  });

  test.each(["Bash", "Monitor", "Workflow", "Agent", "mcp__tools__run", "CustomWorker"])(
    "does not treat a crashed %s owner as proof its tool stopped",
    async (tool) => {
      let rejectStream!: (error: Error) => void;
      const tail = new Promise<never>((_resolve, reject) => {
        rejectStream = reject;
      });
      let capturedOptions: Options | undefined;
      const queryFactory = vi.fn(({ options }: ClaudeQueryInput) => {
        capturedOptions = options;
        return createQueryMock(
          [
            COMPLETED_TURN_EVENTS[0],
            {
              type: "assistant",
              message: {
                content: [
                  {
                    type: "tool_use",
                    id: "bash-writer",
                    name: tool,
                    input: { command: "sleep 16; write-file" },
                  },
                ],
              },
            },
          ],
          { tail },
        );
      });
      const child = createChildProcessStub();
      vi.spyOn(spawnUtils, "spawnProcess").mockReturnValue(child);
      const client = new ClaudeAgentClient({
        logger: createTestLogger(),
        queryFactory,
        resolveBinary: async () => "/test/claude/bin",
      });
      const session = await client.createSession({ provider: "claude", cwd: process.cwd() });
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));
      try {
        const turn = session.run("write the proof file");
        const failed = expect(turn).rejects.toThrow(/^Claude tool cleanup is unconfirmed\./);
        await vi.waitFor(() =>
          expect(events).toContainEqual(
            expect.objectContaining({
              type: "timeline",
              item: expect.objectContaining({ type: "tool_call" }),
            }),
          ),
        );
        capturedOptions!.spawnClaudeCodeProcess!(SPAWN_OPTIONS);
        child.emit("exit", null, "SIGKILL");
        rejectStream(new Error("Claude Code process terminated by signal SIGKILL"));
        await failed;
        await expect(session.startTurn("retry")).rejects.toThrow(
          /^Claude tool cleanup is unconfirmed\./,
        );
        expect(session.describePersistence()?.metadata?.runtimeCleanupUnconfirmed).toBe(true);
        const resumed = await client.resumeSession(
          JSON.parse(JSON.stringify(session.describePersistence())),
        );
        try {
          await expect(resumed.startTurn("retry after restart")).rejects.toThrow(
            /^Claude tool cleanup is unconfirmed\./,
          );
        } finally {
          await resumed.close();
        }
        expect(queryFactory).toHaveBeenCalledTimes(1);
      } finally {
        await session.close();
      }
    },
  );
});
