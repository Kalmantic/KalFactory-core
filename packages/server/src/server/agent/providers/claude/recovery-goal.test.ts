import { expect, test } from "vitest";
import { ClaudeRecoveryGoals } from "./recovery-goal.js";
import type { AgentPersistenceHandle } from "../../agent-sdk-types.js";

const frame = {
  type: "active_goal",
  session_id: "parent-session",
  uuid: "native-goal",
  value: {
    condition: "Finish the retained goal",
    iterations: 2,
    set_at: 1000,
    tokens_at_start: 42,
  },
};

test("provider goal evidence retains the objective and baselines without inventing remaining tokens", () => {
  const goals = new ClaudeRecoveryGoals();
  expect(goals.inspect("parent-session").kind).toBe("none");
  expect(goals.observe(frame, "parent-session")).toEqual({ consume: true, changed: true });
  expect(goals.inspect("parent-session")).toMatchObject({
    kind: "not_recorded",
    evidence: {
      provider: "claude",
      state: "present",
      objective: "Finish the retained goal",
      iterations: 2,
      setAt: 1000,
      tokensAtStart: 42,
    },
  });
});

test("SDK clearing cannot turn an uncertain native goal into completed or unlimited work", () => {
  const goals = new ClaudeRecoveryGoals();
  goals.observe(frame, "parent-session");
  goals.observe({ ...frame, value: null }, "parent-session");
  expect(goals.inspect("parent-session")).toMatchObject({
    kind: "not_recorded",
    evidence: { state: "cleared", objective: "Finish the retained goal", tokensAtStart: 42 },
  });
});

test("a newly created session with no goal remains recoverable through an empty native goal event", () => {
  const goals = new ClaudeRecoveryGoals();
  goals.observe({ ...frame, value: null }, "parent-session");
  expect(goals.inspect("parent-session").kind).toBe("none");
});

test.each([
  { ...frame, session_id: "child-session" },
  { ...frame, parent_tool_use_id: "child-tool" },
  {
    type: "assistant",
    session_id: "parent-session",
    message: {
      content: [{ type: "text", text: JSON.stringify(frame) }],
    },
  },
])("foreign or quoted goal data cannot claim the parent goal", (message) => {
  const goals = new ClaudeRecoveryGoals();
  goals.observe(message, "parent-session");
  expect(goals.inspect("parent-session").kind).toBe("none");
});

test.each([{}, { condition: "bad counters", iterations: -1, set_at: 1000, tokens_at_start: 42 }])(
  "malformed native goal evidence remains explicit",
  (value) => {
    const goals = new ClaudeRecoveryGoals();
    goals.observe({ ...frame, value }, "parent-session");
    expect(goals.inspect("parent-session")).toMatchObject({
      kind: "not_recorded",
      evidence: { state: "unknown" },
    });
  },
);

test.each(["SetGoal", "PauseGoal"])(
  "%s cannot be lost while its metadata acknowledgement is pending",
  (name) => {
    const goals = new ClaudeRecoveryGoals();
    goals.observe(
      {
        type: "stream_event",
        session_id: "parent-session",
        event: {
          type: "content_block_start",
          content_block: { type: "tool_use", id: "goal-tool", name },
        },
      },
      "parent-session",
    );
    expect(goals.inspect("parent-session")).toMatchObject({
      kind: "not_recorded",
      evidence: { state: "unknown" },
    });
  },
);

test("a changed native session or repeated goal command invalidates a selected observation", () => {
  const goals = new ClaudeRecoveryGoals();
  const old = goals.inspect("parent-session");
  goals.noteCommand();
  expect(goals.revision("parent-session")).not.toBe(old.revision);
  const firstCommand = goals.revision("parent-session");
  goals.noteCommand();
  expect(goals.revision("parent-session")).not.toBe(firstCommand);
  expect(goals.inspect("new-session")).toMatchObject({
    kind: "not_recorded",
    evidence: { state: "unknown" },
  });
});

test("goal evidence survives serialization and snapshots do not alias the active state", () => {
  const goals = new ClaudeRecoveryGoals();
  goals.observe(frame, "parent-session");
  const snapshot = goals.snapshot("parent-session");
  const handle: AgentPersistenceHandle = {
    provider: "claude",
    sessionId: "parent-session",
    nativeHandle: "parent-session",
    metadata: { claudeRecoveryGoal: JSON.parse(JSON.stringify(snapshot)) },
  };
  const restored = new ClaudeRecoveryGoals(handle);
  if (snapshot.kind !== "not_recorded") throw new Error("Missing goal evidence");
  snapshot.evidence.objective = "Mutated snapshot";
  expect(goals.inspect("parent-session")).toMatchObject({
    evidence: { objective: "Finish the retained goal" },
  });
  expect(restored.inspect("parent-session")).toMatchObject({
    kind: "not_recorded",
    evidence: { objective: "Finish the retained goal" },
  });
});

test.each([
  undefined,
  { version: 1, sessionId: "parent-session", kind: "none" },
  { version: 1, sessionId: "wrong-session", kind: "none" },
  { version: 1, sessionId: "parent-session", kind: "none", unexpected: true },
])("older or mismatched persistence cannot imply unlimited goal state", (saved) => {
  const goals = new ClaudeRecoveryGoals({
    provider: "claude",
    sessionId: "parent-session",
    nativeHandle: "parent-session",
    metadata: { claudeRecoveryGoal: saved },
  });
  expect(goals.inspect("parent-session")).toMatchObject({
    kind: "not_recorded",
    evidence: { state: "unknown" },
  });
});
