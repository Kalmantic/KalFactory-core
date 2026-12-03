import { expect, test, vi } from "vitest";
import { completeStoppedRecoveryGoal } from "./recovery-goal-completion.js";

function fixture() {
  const expected = {
    sessionId: "thread",
    objective: "Finish the existing Factory goal",
    status: "paused" as const,
    tokenBudget: 240,
    tokensUsed: 120,
    timeUsedSeconds: 8,
    createdAt: 100,
    updatedAt: 200,
  };
  const state = { ...expected, status: "paused" as string };
  const calls: string[] = [];
  const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
    calls.push(method);
    if (method === "thread/goal/get") {
      const { sessionId, ...goal } = state;
      return { goal: { ...goal, threadId: sessionId } };
    }
    if (method === "thread/read")
      return { thread: { id: "thread", status: { type: "idle" }, turns: [] } };
    if (method === "thread/goal/set") {
      expect(params).toEqual({ threadId: "thread", status: "complete", origin: "automatic" });
      state.status = "complete";
      return { goal: state };
    }
    throw Error(`Unexpected native work: ${method}`);
  });
  const admission = vi.fn(async () => {});
  return { expected, state, calls, request, admission };
}

test("completes only the confirmed paused goal without restarting work or changing its allowance", async () => {
  const f = fixture();
  const result = await completeStoppedRecoveryGoal({
    threadId: "thread",
    expected: f.expected,
    request: f.request,
    admission: f.admission,
  });
  expect(result).toEqual({ kind: "recorded", goal: { ...f.expected, status: "completed" } });
  expect(f.calls.filter((method) => method === "thread/goal/set")).toHaveLength(1);
  expect(
    f.calls.every((method) =>
      ["thread/read", "thread/goal/get", "thread/goal/set"].includes(method),
    ),
  ).toBe(true);
});

test.each([
  { label: "active goal", change: { status: "active" } },
  { label: "new native goal", change: { createdAt: 101 } },
  { label: "different objective", change: { objective: "New user goal" } },
  { label: "changed budget", change: { tokenBudget: 400 } },
  { label: "reset usage", change: { tokensUsed: 0 } },
  { label: "additional work", change: { tokensUsed: 121 } },
])("preserves $label before native completion", async ({ change }) => {
  const f = fixture();
  Object.assign(f.state, change);
  await expect(
    completeStoppedRecoveryGoal({
      threadId: "thread",
      expected: f.expected,
      request: f.request,
      admission: f.admission,
    }),
  ).rejects.toThrow("stopped native goal changed");
  expect(f.calls.filter((method) => method === "thread/goal/set")).toEqual([]);
});

test("new native work is never interrupted to complete an old result", async () => {
  const f = fixture();
  const request = async (method: string, params: Record<string, unknown>) =>
    method === "thread/read"
      ? {
          thread: {
            id: "thread",
            status: { type: "active" },
            turns: [{ id: "new-turn", status: "inProgress" }],
          },
        }
      : f.request(method, params);
  await expect(
    completeStoppedRecoveryGoal({
      threadId: "thread",
      expected: f.expected,
      request,
      admission: f.admission,
    }),
  ).rejects.toThrow("new or unconfirmed work");
  expect(f.calls.filter((method) => method !== "thread/goal/get")).toEqual([]);
});

test("Stop after inspection prevents the native completion command", async () => {
  const f = fixture();
  f.admission.mockImplementation(async () => {
    if (f.calls.includes("thread/read")) throw Error("Stopped");
  });
  await expect(
    completeStoppedRecoveryGoal({
      threadId: "thread",
      expected: f.expected,
      request: f.request,
      admission: f.admission,
    }),
  ).rejects.toThrow("Stopped");
  expect(f.calls.filter((method) => method === "thread/goal/set")).toEqual([]);
});

test("an acknowledged completion can be read again without another native write", async () => {
  const f = fixture();
  f.state.status = "complete";
  const result = await completeStoppedRecoveryGoal({
    threadId: "thread",
    expected: f.expected,
    request: f.request,
    admission: f.admission,
  });
  expect(result).toMatchObject({
    kind: "recorded",
    goal: { status: "completed", tokenBudget: 240, tokensUsed: 120 },
  });
  expect(f.calls.filter((method) => method === "thread/goal/set")).toEqual([]);
});

test("a lost completion acknowledgement is reconciled from exact native state without another write", async () => {
  const f = fixture();
  const request = async (method: string, params: Record<string, unknown>) => {
    const value = await f.request(method, params);
    if (method === "thread/goal/set") throw Error("Acknowledgement lost");
    return value;
  };
  const result = await completeStoppedRecoveryGoal({
    threadId: "thread",
    expected: f.expected,
    request,
    admission: f.admission,
  });
  expect(result).toMatchObject({
    kind: "recorded",
    goal: { status: "completed", tokensUsed: 120 },
  });
  expect(f.calls.filter((method) => method === "thread/goal/set")).toHaveLength(1);
});
