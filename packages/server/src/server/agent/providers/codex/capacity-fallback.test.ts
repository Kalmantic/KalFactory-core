import { describe, expect, test, vi } from "vitest";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { AgentStreamEvent } from "../../agent-sdk-types.js";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { asInternals } from "../../../test-utils/class-mocks.js";
import { CodexAppServerAgentSession } from "../codex-app-server-agent.js";

interface SessionAccess {
  connected: boolean;
  currentThreadId: string | null;
  client: { request: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> };
  handleNotification(method: string, params: unknown): void;
}

function hasModelChanged(events: AgentStreamEvent[]): boolean {
  return events.some((event) => event.type === "model_changed");
}

function hasModelListCall(calls: unknown[][]): boolean {
  return calls.some(([method]) => method === "model/list");
}

function makeSession(
  modelList: () => Promise<unknown>,
  canSelectModelAfterCapacity?: (candidate?: string) => boolean,
) {
  const request = vi.fn(async (method: string, ..._args: unknown[]) => {
    if (method === "thread/loaded/list") return { data: ["thread-1"] };
    if (method === "model/list") return modelList();
    if (method === "turn/start") return {};
    throw new Error(`Unexpected request ${method}`);
  });
  const session = new CodexAppServerAgentSession(
    { provider: "codex", cwd: "/workspace/test", model: "model-full", modeId: "auto" },
    null,
    createTestLogger(),
    async (): Promise<ChildProcessWithoutNullStreams> => {
      throw new Error("No real provider process should be launched");
    },
    { canSelectModelAfterCapacity },
  );
  const access = asInternals<SessionAccess>(session);
  access.connected = true;
  access.currentThreadId = "thread-1";
  access.client = { request, dispose: vi.fn(async () => {}) };
  const events: AgentStreamEvent[] = [];
  session.subscribe((event) => events.push(event));
  return { session, access, request, events };
}

async function startTurn(fixture: ReturnType<typeof makeSession>, id = "native-1") {
  await fixture.session.startTurn("Work on the project", { clientMessageId: "client-1" });
  fixture.access.handleNotification("turn/started", { threadId: "thread-1", turn: { id } });
}

function capacityFailure(fixture: ReturnType<typeof makeSession>, id = "native-1") {
  fixture.access.handleNotification("turn/completed", {
    threadId: "thread-1",
    turn: {
      id,
      status: "failed",
      error: { message: "Selected model is at capacity. Please try a different model." },
    },
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const models = {
  data: [
    { id: "model-full", isDefault: true },
    { id: "hidden", hidden: true },
    { id: "unselectable", isSelectable: false },
    { id: "model-next", displayName: "Next model" },
  ],
};

describe("Codex capacity fallback", () => {
  test("keeps an orchestrator-confirmed model after capacity failure", async () => {
    const fixture = makeSession(
      async () => models,
      () => false,
    );
    await startTurn(fixture);
    capacityFailure(fixture);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(fixture.events.filter((event) => event.type === "turn_failed")).toHaveLength(1);
    expect(hasModelChanged(fixture.events)).toBe(false);
    expect(hasModelListCall(fixture.request.mock.calls)).toBe(false);
    expect((await fixture.session.getRuntimeInfo()).model).toBe("model-full");
    await fixture.session.startTurn("Explicit retry on the confirmed model");
    const turns = fixture.request.mock.calls.filter(([method]) => method === "turn/start");
    expect(turns).toHaveLength(2);
    expect(turns[1]?.[1]).toEqual(expect.objectContaining({ model: "model-full" }));
  });

  test("switches the next message after the screenshot's terminal error without retrying the turn", async () => {
    const fixture = makeSession(async () => models);
    await startTurn(fixture);
    fixture.access.handleNotification("item/completed", {
      threadId: "thread-1",
      item: {
        type: "commandExecution",
        id: "already-ran",
        status: "completed",
        command: "touch completed-work",
        aggregatedOutput: "done",
        exitCode: 0,
      },
    });
    expect(fixture.events).toContainEqual(
      expect.objectContaining({
        type: "timeline",
        item: expect.objectContaining({
          type: "tool_call",
          callId: "already-ran",
          status: "completed",
        }),
      }),
    );
    capacityFailure(fixture);
    await vi.waitFor(() => expect(hasModelChanged(fixture.events)).toBe(true));
    expect(fixture.events.filter((event) => event.type === "turn_failed")).toHaveLength(1);
    expect(fixture.events).toContainEqual(
      expect.objectContaining({
        type: "model_changed",
        runtimeInfo: expect.objectContaining({ model: "model-next" }),
      }),
    );
    expect(fixture.events).toContainEqual(
      expect.objectContaining({
        type: "timeline",
        item: expect.objectContaining({
          type: "assistant_message",
          text: expect.stringContaining("failed turn was not resumed"),
        }),
      }),
    );
    expect(fixture.request.mock.calls.filter(([method]) => method === "turn/start")).toHaveLength(
      1,
    );
    expect((await fixture.session.getRuntimeInfo()).model).toBe("model-next");
    await fixture.session.startTurn("Continue");
    const turns = fixture.request.mock.calls.filter(([method]) => method === "turn/start");
    expect(turns).toHaveLength(2);
    expect(turns[1]?.[1]).toEqual(expect.objectContaining({ model: "model-next" }));
  });

  test("a confirmed model wins over pending capacity discovery", async () => {
    const pending = deferred<unknown>();
    let canSelect = true;
    const fixture = makeSession(
      () => pending.promise,
      () => canSelect,
    );
    await startTurn(fixture);
    capacityFailure(fixture);
    await vi.waitFor(() => expect(hasModelListCall(fixture.request.mock.calls)).toBe(true));
    canSelect = false;
    pending.resolve(models);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(hasModelChanged(fixture.events)).toBe(false);
    expect((await fixture.session.getRuntimeInfo()).model).toBe("model-full");
  });

  test("an explicit model choice remains available to a confirmed run", async () => {
    const fixture = makeSession(
      async () => models,
      () => false,
    );
    await fixture.session.setModel("user-confirmed-model");
    await startTurn(fixture);
    capacityFailure(fixture);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect((await fixture.session.getRuntimeInfo()).model).toBe("user-confirmed-model");
    expect(hasModelListCall(fixture.request.mock.calls)).toBe(false);
  });

  test("capacity selection stays within the configured catalog", async () => {
    const fixture = makeSession(
      async () => ({
        data: [
          { id: "model-full" },
          { id: "outside-catalog", isDefault: true },
          { id: "approved-next" },
        ],
      }),
      (candidate) => candidate === undefined || candidate === "approved-next",
    );
    await startTurn(fixture);
    capacityFailure(fixture);
    await vi.waitFor(async () =>
      expect((await fixture.session.getRuntimeInfo()).model).toBe("approved-next"),
    );
    expect(fixture.request.mock.calls.filter(([method]) => method === "turn/start")).toHaveLength(
      1,
    );
  });

  test("a single configured model retains its failure instead of selecting outside the catalog", async () => {
    const fixture = makeSession(
      async () => models,
      (candidate) => candidate === undefined || candidate === "model-full",
    );
    await startTurn(fixture);
    capacityFailure(fixture);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect((await fixture.session.getRuntimeInfo()).model).toBe("model-full");
    expect(hasModelChanged(fixture.events)).toBe(false);
    expect(fixture.events.filter((event) => event.type === "turn_failed")).toHaveLength(1);
  });

  test("keeps the failure and model when no other model is eligible", async () => {
    const fixture = makeSession(async () => ({
      data: [models.data[0], models.data[1], models.data[2]],
    }));
    await startTurn(fixture);
    capacityFailure(fixture);
    await vi.waitFor(() => expect(hasModelListCall(fixture.request.mock.calls)).toBe(true));
    await Promise.resolve();
    expect(fixture.events.filter((event) => event.type === "turn_failed")).toHaveLength(1);
    expect(fixture.events.some((event) => event.type === "model_changed")).toBe(false);
    expect((await fixture.session.getRuntimeInfo()).model).toBe("model-full");
  });

  test("a manual model change wins over pending discovery", async () => {
    const pending = deferred<unknown>();
    const fixture = makeSession(() => pending.promise);
    await startTurn(fixture);
    capacityFailure(fixture);
    await fixture.session.setModel("user-model");
    pending.resolve(models);
    await vi.waitFor(() => expect(hasModelListCall(fixture.request.mock.calls)).toBe(true));
    await Promise.resolve();
    expect(fixture.events.some((event) => event.type === "model_changed")).toBe(false);
    expect((await fixture.session.getRuntimeInfo()).model).toBe("user-model");
  });

  test("a manual model choice made during the failed turn is preserved", async () => {
    const fixture = makeSession(async () => models);
    await startTurn(fixture);
    await fixture.session.setModel("user-model");
    capacityFailure(fixture);
    await Promise.resolve();
    expect(fixture.request.mock.calls.some(([method]) => method === "model/list")).toBe(false);
    expect((await fixture.session.getRuntimeInfo()).model).toBe("user-model");
    expect(fixture.events.filter((event) => event.type === "turn_failed")).toHaveLength(1);
  });

  test("a manual thinking choice made during the failed turn is preserved", async () => {
    const fixture = makeSession(async () => models);
    await startTurn(fixture);
    await fixture.session.setThinkingOption("high");
    capacityFailure(fixture);
    await Promise.resolve();
    expect(fixture.request.mock.calls.some(([method]) => method === "model/list")).toBe(false);
    expect((await fixture.session.getRuntimeInfo()).thinkingOptionId).toBe("high");
  });

  test("a new turn wins over pending discovery", async () => {
    const pending = deferred<unknown>();
    const fixture = makeSession(() => pending.promise);
    await startTurn(fixture);
    capacityFailure(fixture);
    await fixture.session.startTurn("Another request");
    pending.resolve(models);
    await Promise.resolve();
    await Promise.resolve();
    expect(fixture.events.some((event) => event.type === "model_changed")).toBe(false);
    expect((await fixture.session.getRuntimeInfo()).model).toBe("model-full");
  });

  test("ignores stale terminals and does not switch on other errors", async () => {
    const fixture = makeSession(async () => models);
    await startTurn(fixture);
    capacityFailure(fixture, "old-native-turn");
    expect(fixture.events.some((event) => event.type === "turn_failed")).toBe(false);
    fixture.access.handleNotification("turn/completed", {
      threadId: "thread-1",
      turn: {
        id: "native-1",
        status: "failed",
        error: { message: "Sign in required", codexErrorInfo: "unauthorized" },
      },
    });
    await Promise.resolve();
    expect(fixture.request.mock.calls.some(([method]) => method === "model/list")).toBe(false);
    expect(fixture.events.filter((event) => event.type === "turn_failed")).toHaveLength(1);
  });

  test("uses typed overload and excludes aliases of the exhausted model", async () => {
    const fixture = makeSession(async () => ({
      data: [
        { id: "model-full", model: "underlying-full" },
        { id: "alias", model: "underlying-full", isDefault: true },
        { id: "model-next", model: "different-model" },
      ],
    }));
    await startTurn(fixture);
    fixture.access.handleNotification("turn/completed", {
      threadId: "thread-1",
      turn: {
        id: "native-1",
        status: "failed",
        error: { message: "Busy", codexErrorInfo: "serverOverloaded" },
      },
    });
    await vi.waitFor(() => expect(hasModelChanged(fixture.events)).toBe(true));
    expect((await fixture.session.getRuntimeInfo()).model).toBe("model-next");
  });

  test("does not let a late duplicate failure select twice or disturb a newer turn", async () => {
    const pending = deferred<unknown>();
    const fixture = makeSession(() => pending.promise);
    await startTurn(fixture);
    capacityFailure(fixture);
    capacityFailure(fixture);
    expect(fixture.events.filter((event) => event.type === "turn_failed")).toHaveLength(1);
    await fixture.session.startTurn("New work");
    fixture.access.handleNotification("turn/started", {
      threadId: "thread-1",
      turn: { id: "native-2" },
    });
    capacityFailure(fixture);
    pending.resolve(models);
    await Promise.resolve();
    await Promise.resolve();
    expect(fixture.events.filter((event) => event.type === "turn_failed")).toHaveLength(1);
    expect(fixture.events.some((event) => event.type === "model_changed")).toBe(false);
  });

  test("closing while discovery is pending prevents the switch", async () => {
    const pending = deferred<unknown>();
    const fixture = makeSession(() => pending.promise);
    await startTurn(fixture);
    capacityFailure(fixture);
    await fixture.session.close();
    pending.resolve(models);
    await Promise.resolve();
    await Promise.resolve();
    expect(fixture.events.some((event) => event.type === "model_changed")).toBe(false);
  });

  test("a manual thinking change also cancels the pending switch", async () => {
    const pending = deferred<unknown>();
    const fixture = makeSession(() => pending.promise);
    await startTurn(fixture);
    capacityFailure(fixture);
    await fixture.session.setThinkingOption("high");
    pending.resolve(models);
    await Promise.resolve();
    await Promise.resolve();
    expect(fixture.events.some((event) => event.type === "model_changed")).toBe(false);
    expect((await fixture.session.getRuntimeInfo()).model).toBe("model-full");
  });

  test("discovery failure keeps the original capacity error and has a bounded request", async () => {
    const fixture = makeSession(async () => {
      throw new Error("Catalog unavailable");
    });
    await startTurn(fixture);
    capacityFailure(fixture);
    await vi.waitFor(() => expect(fixture.request).toHaveBeenCalledWith("model/list", {}, 5000));
    await Promise.resolve();
    expect(fixture.events.filter((event) => event.type === "turn_failed")).toHaveLength(1);
    expect(fixture.events.some((event) => event.type === "model_changed")).toBe(false);
  });

  test("a conflicting typed authentication error cannot trigger a model switch", async () => {
    const fixture = makeSession(async () => models);
    await startTurn(fixture);
    fixture.access.handleNotification("turn/completed", {
      threadId: "thread-1",
      turn: {
        id: "native-1",
        status: "failed",
        error: {
          message: "Selected model is at capacity. Please try a different model.",
          codexErrorInfo: "unauthorized",
        },
      },
    });
    await Promise.resolve();
    expect(fixture.request.mock.calls.some(([method]) => method === "model/list")).toBe(false);
  });
});
