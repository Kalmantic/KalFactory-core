import { expect, test, vi } from "vitest";
import { settleCodexGoalForClose } from "./goal-close.js";

const goal = {
  threadId: "thread",
  objective: "Keep the approved goal",
  status: "active",
  tokenBudget: 1000,
  tokensUsed: 700,
  timeUsedSeconds: 40,
  createdAt: 100,
  updatedAt: 200,
};
function fixture(original: unknown, settled: unknown) {
  let reads = 0;
  const request = vi.fn(async (method: string) => {
    if (method === "thread/goal/get") return { goal: ++reads === 1 ? original : settled };
    if (method === "thread/goal/set") return { goal: settled };
    if (method === "thread/read")
      return { thread: { id: "thread", status: { type: "idle" }, turns: [] } };
    throw new Error(`Unexpected request ${method}`);
  });
  return { threadId: "thread", request, admission: () => {} };
}

test("records final usage without resetting the finite native budget", async () => {
  const input = fixture(goal, { ...goal, status: "paused", tokensUsed: 725, timeUsedSeconds: 42 });
  expect(await settleCodexGoalForClose(input)).toMatchObject({
    kind: "recorded",
    goal: { status: "paused", tokenBudget: 1000, tokensUsed: 725, timeUsedSeconds: 42 },
  });
  expect(input.request.mock.calls).toContainEqual([
    "thread/goal/set",
    { threadId: "thread", status: "paused" },
  ]);
});

test.each(["paused", "blocked", "budgetLimited", "complete"])(
  "preserves an already inactive %s goal without reopening it",
  async (status) => {
    const input = fixture({ ...goal, status }, { ...goal, status });
    expect(await settleCodexGoalForClose(input)).toMatchObject({ kind: "recorded" });
    expect(input.request.mock.calls.some(([method]) => method === "thread/goal/set")).toBe(false);
  },
);

test.each([
  { ...goal, status: "active" },
  { ...goal, status: "paused", tokenBudget: null },
  { ...goal, status: "paused", tokensUsed: 0 },
  { ...goal, status: "paused", timeUsedSeconds: 0 },
  { ...goal, status: "paused", createdAt: 300 },
  { ...goal, status: "paused", objective: "A newer user goal" },
  null,
])("withholds acknowledgement when final scheduling or accounting changed: %j", async (settled) => {
  await expect(settleCodexGoalForClose(fixture(goal, settled))).rejects.toThrow(/unconfirmed/);
});

test("missing budget evidence cannot become an unlimited stopped goal", async () => {
  const input = fixture({ ...goal, tokenBudget: undefined }, null);
  await expect(settleCodexGoalForClose(input)).rejects.toThrow(/not recorded/);
  expect(input.request).toHaveBeenCalledTimes(1);
});

test("a goal created during shutdown cannot be acknowledged as an absent goal", async () => {
  const input = fixture(null, goal);
  await expect(settleCodexGoalForClose(input)).rejects.toThrow(/unconfirmed/);
  expect(input.request.mock.calls.some(([method]) => method === "thread/goal/set")).toBe(false);
});

test("a changed transport during the first read prevents a native mutation", async () => {
  const input = fixture(goal, { ...goal, status: "paused" });
  let calls = 0;
  input.admission = () => {
    if (++calls > 1) throw new Error("transport changed");
  };
  await expect(settleCodexGoalForClose(input)).rejects.toThrow("transport changed");
  expect(input.request).toHaveBeenCalledTimes(1);
});
