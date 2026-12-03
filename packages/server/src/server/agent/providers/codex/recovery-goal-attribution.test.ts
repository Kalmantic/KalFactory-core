import { mkdtemp, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { expect, test } from "vitest";
import { confirmRecoveryGoalAttribution } from "./recovery-goal-attribution.js";

test.each([
  "goal",
  "user",
  "different-thread",
  "different-turn",
  "contradictory-turn",
  "malformed",
])("native rollout provenance remains explicit: %s", async (kind) => {
  const root = await mkdtemp(path.join(tmpdir(), "goal-attribution-")),
    file = path.join(root, "rollout.jsonl");
  const metadata = {
    type: "session_meta",
    payload: { id: kind === "different-thread" ? "other" : "thread" },
  };
  const event = {
    type: "event_msg",
    payload: {
      type: "task_started",
      turn_id: "turn",
      turn_attribution: {
        turn_id: kind === "contradictory-turn" ? "other" : "turn",
        turn_trigger: kind === "user" ? "user" : "goal",
      },
    },
  };
  await writeFile(file, JSON.stringify(metadata) + "\n" + JSON.stringify(event) + "\n");
  try {
    const result = await confirmRecoveryGoalAttribution({
      threadId: "thread",
      turnId: kind === "different-turn" ? "other" : "turn",
      admission: () => {},
      request: async () =>
        kind === "malformed"
          ? { thread: { id: "thread", path: null } }
          : { thread: { id: "thread", path: file } },
    });
    expect(result).toBe(kind === "goal");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stop before persisted provenance read prevents all native access", async () => {
  let requests = 0;
  await expect(
    confirmRecoveryGoalAttribution({
      threadId: "thread",
      turnId: "turn",
      admission: () => {
        throw new Error("Stopped");
      },
      request: async () => {
        requests++;
        return {};
      },
    }),
  ).rejects.toThrow("Stopped");
  expect(requests).toBe(0);
});
