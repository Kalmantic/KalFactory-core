import { expect, test } from "vitest";
import { FactoryGoalTurnWaitSchema, FactoryGoalTurnStopSchema } from "./messages.js";
const base = { version: 1, dispatchId: "dispatch", goalId: "goal", generation: 1 };
test("wait preserves acknowledged requests and permits digest-bound lookup without weakening Stop", () => {
  expect(
    FactoryGoalTurnWaitSchema.safeParse({ ...base, expectedTurnId: "turn", timeoutMs: 1000 })
      .success,
  ).toBe(true);
  const pending = { ...base, expectedPromptDigest: "a".repeat(64), timeoutMs: 1000 };
  expect(FactoryGoalTurnWaitSchema.safeParse(pending).success).toBe(true);
  expect(FactoryGoalTurnStopSchema.safeParse(base).success).toBe(false);
});
test.each(["", "unrecorded", "G".repeat(64)])(
  "wait rejects invalid prompt digest %s",
  (expectedPromptDigest) => {
    expect(
      FactoryGoalTurnWaitSchema.safeParse({ ...base, expectedPromptDigest, timeoutMs: 1000 })
        .success,
    ).toBe(false);
  },
);
