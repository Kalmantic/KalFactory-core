import { describe, expect, test } from "vitest";
import { SessionInboundMessageSchema, SessionOutboundMessageSchema } from "./messages.js";

describe("Factory session goal protocol", () => {
  const goal = {
    version: 1,
    goalId: "factory-goal-1",
    generation: 2,
    objectiveDigest: "a".repeat(64),
    sessionId: "session-1",
    status: "active",
    revision: 0,
    visibility: "branch-visible",
  } as const;

  test("round-trips correlated goal inspection and revisioned transitions", () => {
    const get = { type: "agent.factory_goal.get.request", agentId: "agent-1", requestId: "r1" };
    const transition = {
      type: "agent.factory_goal.transition.request",
      agentId: "agent-1",
      requestId: "r2",
      transition: {
        goalId: goal.goalId,
        generation: 2,
        expectedRevision: 0,
        commandId: "c1",
        status: "paused",
      },
    };
    expect(SessionInboundMessageSchema.parse(get)).toEqual(get);
    expect(SessionInboundMessageSchema.parse(transition)).toEqual(transition);
    const response = {
      type: "agent.factory_goal.get.response",
      payload: { requestId: "r1", agentId: "agent-1", goal, error: null },
    };
    expect(SessionOutboundMessageSchema.parse(response)).toEqual(response);
  });

  test("rejects malformed identity, digest, revision and status", () => {
    const response = (value: unknown) => ({
      type: "agent.factory_goal.get.response",
      payload: { requestId: "r1", agentId: "agent-1", goal: value, error: null },
    });
    for (const invalid of [
      { ...goal, objectiveDigest: "x" },
      { ...goal, revision: -1 },
      { ...goal, status: "done" },
      { ...goal, goalId: "" },
    ]) {
      expect(SessionOutboundMessageSchema.safeParse(response(invalid)).success).toBe(false);
    }
  });
});
