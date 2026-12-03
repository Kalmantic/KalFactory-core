import { vi } from "vitest";
import type { FakePiSession } from "./fake-pi.js";
import type { PiFactorySessionGoal } from "../options.js";

export function configureGoalBridge(
  session: FakePiSession,
  goal: PiFactorySessionGoal,
  recovery?: unknown,
) {
  session.commands = [{ name: "openkals_factory_goal_v1", source: "extension" }];
  const controls: Array<Record<string, unknown>> = [];
  let status: "active" | "paused" | "blocked" | "completed" = "active";
  let revision = 0;
  let holdControl: Promise<void> | undefined;
  let mismatch = false;
  session.prompt = vi.fn(async (message: string) => {
    if (!message.startsWith("/openkals_factory_goal_v1 ")) return {};
    const encoded = message.slice("/openkals_factory_goal_v1 ".length);
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as {
      requestId: string;
      action: string;
      transition?: { status: typeof status; expectedRevision: number };
    };
    controls.push(payload);
    if (holdControl) await holdControl;
    if (payload.action === "transition" && payload.transition) {
      status = payload.transition.status;
      revision = payload.transition.expectedRevision + 1;
    }
    const state = {
      version: 1,
      goalId: mismatch ? "wrong" : goal.goalId,
      generation: goal.generation,
      objectiveDigest: goal.objectiveDigest,
      sessionId: session.state.sessionId,
      status,
      revision,
      visibility: "branch-visible",
    };
    session.emit({
      type: "extension_ui_request",
      id: payload.requestId,
      method: "notify",
      message: `OPENKALS_COMMAND_RESULT ${JSON.stringify({
        requestId: payload.requestId,
        ok: true,
        result:
          payload.action === "recovery" && recovery !== undefined ? { state, recovery } : state,
      })}`,
    });
    return { agentInvoked: false };
  });
  return {
    controls,
    hold(promise: Promise<void>) {
      holdControl = promise;
    },
    release() {
      holdControl = undefined;
    },
    mismatch() {
      mismatch = true;
    },
  };
}
