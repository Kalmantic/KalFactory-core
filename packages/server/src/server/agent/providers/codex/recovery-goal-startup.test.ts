import { expect, test, vi } from "vitest";
import { RecoveryGoalStartup } from "./recovery-goal-startup.js";

function notify(startup: RecoveryGoalStartup, trigger = "goal", id = "turn", threadId = "thread") {
  startup.observe("turn/started", { threadId, turn: { id } });
  startup.observe("codex/event/task_started", {
    threadId,
    msg: {
      type: "task_started",
      turn_id: id,
      turn_attribution: { turn_id: id, turn_trigger: trigger },
    },
  });
}

test("only the exact attributed request can claim a prepared goal", () => {
  const startup = new RecoveryGoalStartup("request", "original prompt", "thread");
  expect(() =>
    startup.assertRequest("new prompt", {
      clientMessageId: "request",
      recoveryStartupAdmission: () => {},
    }),
  ).toThrow("exact attributed");
  expect(() =>
    startup.assertRequest("original prompt", {
      clientMessageId: "request",
      recoveryStartupAdmission: () => {},
    }),
  ).toThrow("exact attributed");
});

test("a goal receipt requires both matching native start and positive goal attribution", async () => {
  const startup = new RecoveryGoalStartup("request", "prompt", "thread");
  startup.assertRequest("prompt", {
    clientMessageId: "request",
    recoveryStartupAdmission: () => {},
  });
  const result = startup.start(
    async () => {
      notify(startup, "goal", "unrelated", "other-thread");
      startup.observe("codex/event/task_started", {
        threadId: "thread",
        msg: {
          type: "task_started",
          turn_id: "turn",
          turn_attribution: { turn_id: "turn", turn_trigger: "goal" },
        },
      });
      startup.observe("turn/started", { threadId: "thread", turn: { id: "turn" } });
    },
    () => {},
  );
  await expect(result).resolves.toBe("turn");
  await expect(
    startup.start(
      async () => {},
      () => {},
    ),
  ).rejects.toThrow("cannot be replayed");
});

test("new user activity cannot become the old goal's startup acknowledgement", async () => {
  const startup = new RecoveryGoalStartup("request", "prompt", "thread");
  await expect(
    startup.start(
      async () => notify(startup, "user"),
      () => {},
    ),
  ).rejects.toThrow("different activity");
});

test("contradictory native identities withhold startup", async () => {
  const startup = new RecoveryGoalStartup("request", "prompt", "thread");
  await expect(
    startup.start(
      async () => {
        startup.observe("turn/started", { threadId: "thread", turn: { id: "first" } });
        startup.observe("codex/event/task_started", {
          threadId: "thread",
          msg: {
            type: "task_started",
            turn_id: "second",
            turn_attribution: { turn_id: "second", turn_trigger: "goal" },
          },
        });
      },
      () => {},
    ),
  ).rejects.toThrow("mismatched");
});

test("Stop during native activation wins over a later start acknowledgement", async () => {
  const startup = new RecoveryGoalStartup("request", "prompt", "thread");
  await expect(
    startup.start(
      async () => {
        startup.close();
        notify(startup);
      },
      () => {},
    ),
  ).rejects.toThrow("stopped");
});

test("missing native attribution stays unconfirmed after a bounded wait", async () => {
  vi.useFakeTimers();
  try {
    const startup = new RecoveryGoalStartup("request", "prompt", "thread");
    const result = startup.start(
      async () => startup.observe("turn/started", { threadId: "thread", turn: { id: "turn" } }),
      () => {},
    );
    const assertion = expect(result).rejects.toThrow("not acknowledged");
    await vi.advanceTimersByTimeAsync(15000);
    await assertion;
  } finally {
    vi.useRealTimers();
  }
});
