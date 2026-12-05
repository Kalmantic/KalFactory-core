import { describe, expect, test, vi } from "vitest";
import { FactoryCodexGoalControl } from "./factory-goal-control.js";

function fixture() {
  let goal: { objective: string; status: string } | null = null;
  const request = vi.fn(
    async (method: string, params: Record<string, unknown>): Promise<unknown> => {
      if (method === "thread/goal/get") return { goal: goal && { ...goal } };
      if (method === "thread/goal/set") {
        goal = {
          objective: (params.objective as string) ?? goal!.objective,
          status: params.status as string,
        };
        return { goal };
      }
      throw new Error(`Unexpected RPC: ${method}`);
    },
  );
  const stopCurrentTurn = vi.fn(async () => {});
  const transport = { threadId: "thread", request, stopCurrentTurn };
  const control = new FactoryCodexGoalControl();
  const input = { goalId: "factory:checking:phase1", objective: "Return a Phase 1 receipt" };
  const run = (operation: "start" | "complete", override = {}) =>
    control.run(JSON.stringify({ operation, ...input, ...override }), async () => transport);
  return {
    control,
    input,
    request,
    stopCurrentTurn,
    run,
    setGoal: (value: typeof goal) => {
      goal = value;
    },
  };
}

describe("Factory native Codex goal handoff", () => {
  test("completes only the owned phase with automatic provenance and stops its existing turn", async () => {
    const f = fixture();
    await f.run("start");
    expect(f.control.unsettled).toBe(true);
    f.control.observePrompt(f.input.goalId);
    f.control.observePrompt(`${f.input.goalId}:correction-1`);
    await f.run("complete");
    expect(f.control.unsettled).toBe(false);
    expect(f.request.mock.calls.filter(([method]) => method === "thread/goal/set")).toEqual([
      [
        "thread/goal/set",
        { threadId: "thread", objective: f.input.objective, status: "active", origin: "automatic" },
      ],
      ["thread/goal/set", { threadId: "thread", status: "complete", origin: "automatic" }],
    ]);
    expect(f.stopCurrentTurn).toHaveBeenCalledTimes(1);
  });

  test("retries acknowledged setup and completion without reactivating a finished goal", async () => {
    const f = fixture();
    await f.run("start");
    await f.run("start");
    await f.run("complete");
    await f.run("complete");
    await f.run("start");
    expect(f.request.mock.calls.filter(([method]) => method === "thread/goal/set")).toHaveLength(2);
  });

  test.each(["active", "paused", "complete"])(
    "preserves a newer user goal even with the same objective (%s)",
    async (status) => {
      const f = fixture();
      await f.run("start");
      await f.control.userCommand(async () => f.setGoal({ objective: f.input.objective, status }));
      const writes = f.request.mock.calls.length;
      await expect(f.run("complete")).rejects.toThrow("newer goal was preserved");
      expect(
        f.request.mock.calls.slice(writes).every(([method]) => method === "thread/goal/get"),
      ).toBe(true);
      expect(f.stopCurrentTurn).not.toHaveBeenCalled();
    },
  );

  test("preserves a new user prompt that supersedes the phase", async () => {
    const f = fixture();
    await f.run("start");
    f.control.observePrompt("new-user-message");
    await expect(f.run("complete")).rejects.toThrow("newer goal was preserved");
    expect(f.stopCurrentTurn).not.toHaveBeenCalled();
  });

  test("does not adopt an active native goal after a session reload", async () => {
    const f = fixture();
    f.setGoal({ objective: f.input.objective, status: "active" });
    await expect(f.run("start")).rejects.toThrow("existing native goal needs recovery");
    await expect(f.run("complete")).rejects.toThrow("newer goal was preserved");
    expect(f.request.mock.calls.every(([method]) => method === "thread/goal/get")).toBe(true);
  });

  test("refuses a different phase token or changed native objective", async () => {
    const f = fixture();
    await f.run("start");
    await expect(f.run("complete", { goalId: "phase2" })).rejects.toThrow(
      "newer goal was preserved",
    );
    f.setGoal({ objective: "A newer native objective", status: "active" });
    await expect(f.run("complete")).rejects.toThrow("newer goal was preserved");
    expect(f.stopCurrentTurn).not.toHaveBeenCalled();
  });

  test("propagates rejected native updates and never interrupts after an unconfirmed completion", async () => {
    const f = fixture();
    await f.run("start");
    f.request.mockImplementationOnce(async () => ({
      goal: { objective: f.input.objective, status: "active" },
    }));
    f.request.mockImplementationOnce(async () => {
      throw new Error("transport refused");
    });
    await expect(f.run("complete")).rejects.toThrow("transport refused");
    expect(f.control.unsettled).toBe(true);
    expect(f.stopCurrentTurn).not.toHaveBeenCalled();
  });

  test("requires completion readback and a successful turn interrupt", async () => {
    const f = fixture();
    await f.run("start");
    f.stopCurrentTurn.mockRejectedValueOnce(new Error("interrupt refused"));
    await expect(f.run("complete")).rejects.toThrow("interrupt refused");
    f.setGoal({ objective: f.input.objective, status: "paused" });
    await expect(f.run("complete")).rejects.toThrow("no longer active");
  });

  test("retains ownership when the native server acknowledges a write without completing the goal", async () => {
    const f = fixture();
    await f.run("start");
    f.request.mockImplementationOnce(async () => ({
      goal: { objective: f.input.objective, status: "active" },
    }));
    f.request.mockImplementationOnce(async () => ({}));
    await expect(f.run("complete")).rejects.toThrow("completion was not acknowledged");
    expect(f.control.unsettled).toBe(true);
    expect(f.stopCurrentTurn).not.toHaveBeenCalled();
  });

  test("requires a real readback, not a successful transport with an empty response", async () => {
    const f = fixture();
    f.request.mockResolvedValueOnce({});
    await expect(f.run("start")).rejects.toThrow();
    expect(f.request).toHaveBeenCalledTimes(1);
  });

  test("serializes a user goal update arriving during completion after the old completion", async () => {
    const f = fixture();
    await f.run("start");
    const completion = f.run("complete");
    const update = f.control.userCommand(async () =>
      f.setGoal({ objective: "User's new goal", status: "active" }),
    );
    await completion;
    await update;
    await expect(f.run("complete")).rejects.toThrow("newer goal was preserved");
    expect(f.stopCurrentTurn).toHaveBeenCalledTimes(1);
  });
});

test("ordinary task acknowledgement cannot activate a daemon recovery reservation", async () => {
  const f = fixture();
  const connect = async () => ({
    threadId: "thread",
    request: f.request,
    stopCurrentTurn: f.stopCurrentTurn,
  });
  await f.control.prepare(JSON.stringify({ operation: "start", ...f.input }), connect);
  await f.control.activatePreparedPrompt(f.input.goalId, connect);
  expect(await f.request("thread/goal/get", { threadId: "thread" })).toEqual({
    goal: { objective: f.input.objective, status: "paused" },
  });
  expect(f.request.mock.calls.filter(([method]) => method === "thread/goal/set")).toHaveLength(1);
  await f.run("start");
  expect(await f.request("thread/goal/get", { threadId: "thread" })).toEqual({
    goal: { objective: f.input.objective, status: "active" },
  });
});
