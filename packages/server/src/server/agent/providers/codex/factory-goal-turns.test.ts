import { afterEach, expect, test, vi } from "vitest";
import { stopFactoryCodexGoalTurns } from "./factory-goal-turns.js";
const idle = () => ({ thread: { id: "thread", status: { type: "idle" }, turns: [] } });
const active = (id = "queued-goal-turn") => ({
  thread: { id: "thread", status: { type: "active" }, turns: [{ id, status: "inProgress" }] },
});
afterEach(() => vi.useRealTimers());

test("stops a queued continuation that starts after the first idle read", async () => {
  let reads = 0,
    stopped = false;
  const request = vi.fn(async (method: string) => {
    if (method === "thread/read") return ++reads === 1 || stopped ? idle() : active();
    if (method === "turn/interrupt") {
      stopped = true;
      return {};
    }
    throw new Error(method);
  });
  await stopFactoryCodexGoalTurns({ threadId: "thread", request, admission: () => {} });
  expect(request.mock.calls).toContainEqual([
    "turn/interrupt",
    { threadId: "thread", turnId: "queued-goal-turn" },
  ]);
  expect(reads).toBeGreaterThanOrEqual(4);
});

test("drains a second queued continuation after the first interrupt", async () => {
  let interrupts = 0;
  const request = vi.fn(async (method: string) => {
    if (method === "thread/read") return interrupts >= 2 ? idle() : active(`queued-${interrupts}`);
    if (method === "turn/interrupt") {
      interrupts++;
      return {};
    }
    throw new Error(method);
  });
  await stopFactoryCodexGoalTurns({ threadId: "thread", request, admission: () => {} });
  expect(interrupts).toBe(2);
});

test("preserves a newer user prompt that arrives while native state is read", async () => {
  let owned = true;
  const request = vi.fn(async () => {
    owned = false;
    return active();
  });
  await expect(
    stopFactoryCodexGoalTurns({
      threadId: "thread",
      request,
      admission: () => {
        if (!owned) throw new Error("newer prompt");
      },
    }),
  ).rejects.toThrow("newer prompt");
  expect(request).toHaveBeenCalledTimes(1);
});

test("propagates interrupt refusal while that exact native turn remains active", async () => {
  const request = vi.fn(async (method: string) => {
    if (method === "thread/read") return active();
    throw new Error("interrupt refused");
  });
  await expect(
    stopFactoryCodexGoalTurns({ threadId: "thread", request, admission: () => {} }),
  ).rejects.toThrow("interrupt refused");
});

test("reconciles a native completion that wins the interrupt race", async () => {
  let ended = false;
  const request = vi.fn(async (method: string) => {
    if (method === "thread/read") return ended ? idle() : active();
    ended = true;
    throw new Error("already completed");
  });
  await stopFactoryCodexGoalTurns({ threadId: "thread", request, admission: () => {} });
});

test.each(["notLoaded", "systemError", "foreign"])("refuses %s native evidence", async (kind) => {
  const request = vi.fn(async () => ({
    thread: {
      id: kind === "foreign" ? "other-thread" : "thread",
      status: { type: kind === "foreign" ? "idle" : kind },
      turns: [],
    },
  }));
  await expect(
    stopFactoryCodexGoalTurns({ threadId: "thread", request, admission: () => {} }),
  ).rejects.toThrow();
});

test("times out when active native work has no interruptible turn identity", async () => {
  vi.useFakeTimers();
  const request = vi.fn(async () => ({
    thread: { id: "thread", status: { type: "active" }, turns: [] },
  }));
  const result = expect(
    stopFactoryCodexGoalTurns({ threadId: "thread", request, admission: () => {} }),
  ).rejects.toThrow("active or queued work");
  await vi.advanceTimersByTimeAsync(15_100);
  await result;
});

const unsupportedTurns = () =>
  Object.assign(new Error("list_turns is not supported yet"), { code: -32601 });

test("a backend without turn listing must positively acknowledge stable idle", async () => {
  const request = vi.fn(async (_method: string, params: Record<string, unknown>) => {
    if (params.includeTurns) throw unsupportedTurns();
    return { thread: { id: "thread", status: { type: "idle" } } };
  });
  await stopFactoryCodexGoalTurns({ threadId: "thread", request, admission: () => {} });
  expect(
    request.mock.calls.filter(([, p]) => p.includeTurns === false).length,
  ).toBeGreaterThanOrEqual(3);
  expect(request.mock.calls.some(([method]) => method === "turn/interrupt")).toBe(false);
});

test.each(["active", "notLoaded", "systemError"])(
  "missing turn identities cannot clear %s native work",
  async (status) => {
    const request = vi.fn(async (_method: string, params: Record<string, unknown>) => {
      if (params.includeTurns) throw unsupportedTurns();
      return { thread: { id: "thread", status: { type: status } } };
    });
    await expect(
      stopFactoryCodexGoalTurns({ threadId: "thread", request, admission: () => {} }),
    ).rejects.toThrow();
    expect(request.mock.calls.some(([method]) => method === "turn/interrupt")).toBe(false);
  },
);

test("a backend's idle-to-active race remains unconfirmed without turn identities", async () => {
  let reads = 0;
  const request = vi.fn(async (_method: string, params: Record<string, unknown>) => {
    if (params.includeTurns) throw unsupportedTurns();
    return { thread: { id: "thread", status: { type: ++reads === 1 ? "idle" : "active" } } };
  });
  await expect(
    stopFactoryCodexGoalTurns({ threadId: "thread", request, admission: () => {} }),
  ).rejects.toThrow();
  expect(reads).toBe(2);
});

test("other native read errors cannot become an idle-only acknowledgement", async () => {
  const request = vi.fn(async () => {
    throw Object.assign(new Error("Service unavailable"), { code: -32601 });
  });
  await expect(
    stopFactoryCodexGoalTurns({ threadId: "thread", request, admission: () => {} }),
  ).rejects.toThrow("Service unavailable");
  expect(request).toHaveBeenCalledTimes(1);
});

test("an idle-only response cannot hide contradictory in-progress work", async () => {
  const request = async (_method: string, params: Record<string, unknown>) => {
    if (params.includeTurns) throw unsupportedTurns();
    return {
      thread: {
        id: "thread",
        status: { type: "idle" },
        turns: [{ id: "still-running", status: "inProgress" }],
      },
    };
  };
  await expect(
    stopFactoryCodexGoalTurns({ threadId: "thread", request, admission: () => {} }),
  ).rejects.toThrow("contradicts");
});
