import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { dirname } from "node:path";
import pino from "pino";
import { describe, expect, test, vi } from "vitest";

import type {
  AgentCapabilityFlags,
  AgentPromptInput,
  AgentSession,
  AgentStreamEvent,
  AgentRuntimeInfo,
  FactorySessionGoalState,
} from "./agent-sdk-types.js";
import { wrapSessionProvider } from "./provider-registry.js";
import { PiRpcAgentClient } from "./providers/pi/agent.js";
import type { PiFactorySessionGoal } from "./providers/pi/options.js";
import { FakePi } from "./providers/pi/test-utils/fake-pi.js";

type OptionalAgentSessionMethodName = {
  [K in keyof AgentSession]-?: undefined extends AgentSession[K]
    ? NonNullable<AgentSession[K]> extends (...args: never[]) => unknown
      ? K
      : never
    : never;
}[keyof AgentSession];

const OPTIONAL_AGENT_SESSION_METHOD_NAMES = [
  "steerActiveTurn",
  "subscribePersistence",
  "getFactorySessionGoal",
  "transitionFactorySessionGoal",
  "failFactoryGoalSetup",
  "listCommands",
  "setModel",
  "setThinkingOption",
  "setFeature",
  "revertConversation",
  "revertFiles",
  "revertBoth",
  "tryHandleOutOfBand",
] as const satisfies readonly OptionalAgentSessionMethodName[];

type MissingOptionalAgentSessionMethod = Exclude<
  OptionalAgentSessionMethodName,
  (typeof OPTIONAL_AGENT_SESSION_METHOD_NAMES)[number]
>;

const _allOptionalAgentSessionMethodsAreCovered: MissingOptionalAgentSessionMethod extends never
  ? true
  : never = true;

const CAPABILITIES: AgentCapabilityFlags = {
  supportsStreaming: true,
  supportsSessionPersistence: true,
  supportsDynamicModes: true,
  supportsMcpServers: true,
  supportsReasoningStream: true,
  supportsToolInvocations: true,
  supportsRewindConversation: true,
  supportsRewindFiles: true,
  supportsRewindBoth: true,
};

const RUNTIME_INFO: AgentRuntimeInfo = {
  provider: "claude",
  sessionId: "session-1",
};

const GOAL_STATE: FactorySessionGoalState = {
  version: 1,
  goalId: "goal-1",
  generation: 1,
  objectiveDigest: "digest",
  sessionId: "session-1",
  status: "active",
  revision: 0,
  visibility: "branch-visible",
};

class FakeSession implements AgentSession {
  readonly provider = "claude";
  readonly id = "session-1";
  readonly capabilities = CAPABILITIES;
  readonly features = [];
  readonly recordedCalls: string[] = [];

  async run() {
    this.recordedCalls.push("run");
    return { timeline: [] };
  }

  async startTurn() {
    this.recordedCalls.push("startTurn");
    return { turnId: "turn-1" };
  }

  async steerActiveTurn() {
    this.recordedCalls.push("steerActiveTurn");
    return { status: "accepted" as const };
  }

  async getFactorySessionGoal() {
    this.recordedCalls.push("getFactorySessionGoal");
    return GOAL_STATE;
  }

  async transitionFactorySessionGoal() {
    this.recordedCalls.push("transitionFactorySessionGoal");
    return GOAL_STATE;
  }

  async failFactoryGoalSetup(): Promise<never> {
    this.recordedCalls.push("failFactoryGoalSetup");
    throw new Error("setup failed");
  }

  subscribe(_callback: (event: AgentStreamEvent) => void) {
    this.recordedCalls.push("subscribe");
    return () => {};
  }

  async *streamHistory() {
    this.recordedCalls.push("streamHistory");
    yield* emptyHistory();
  }

  async getRuntimeInfo() {
    this.recordedCalls.push("getRuntimeInfo");
    return RUNTIME_INFO;
  }

  async getAvailableModes() {
    this.recordedCalls.push("getAvailableModes");
    return [];
  }

  async getCurrentMode() {
    this.recordedCalls.push("getCurrentMode");
    return null;
  }

  async setMode(_modeId: string) {
    this.recordedCalls.push("setMode");
  }

  getPendingPermissions() {
    this.recordedCalls.push("getPendingPermissions");
    return [];
  }

  async respondToPermission() {
    this.recordedCalls.push("respondToPermission");
  }

  describePersistence() {
    this.recordedCalls.push("describePersistence");
    return null;
  }

  subscribePersistence(callback: () => void) {
    this.recordedCalls.push("subscribePersistence");
    callback();
    return () => {
      this.recordedCalls.push("unsubscribePersistence");
    };
  }

  async interrupt() {
    this.recordedCalls.push("interrupt");
  }

  async close() {
    this.recordedCalls.push("close");
  }

  async listCommands() {
    this.recordedCalls.push("listCommands");
    return [];
  }

  async setModel() {
    this.recordedCalls.push("setModel");
  }

  async setThinkingOption() {
    this.recordedCalls.push("setThinkingOption");
  }

  async setFeature() {
    this.recordedCalls.push("setFeature");
  }

  async revertConversation() {
    this.recordedCalls.push("revertConversation");
  }

  async revertFiles() {
    this.recordedCalls.push("revertFiles");
  }

  async revertBoth() {
    this.recordedCalls.push("revertBoth");
  }

  tryHandleOutOfBand(_prompt: AgentPromptInput) {
    this.recordedCalls.push("tryHandleOutOfBand");
    return {
      run: async () => {
        this.recordedCalls.push("tryHandleOutOfBand.run");
      },
    };
  }
}

async function* emptyHistory(): AsyncGenerator<AgentStreamEvent> {
  for (const event of [] as AgentStreamEvent[]) {
    yield event;
  }
}

describe("wrapSessionProvider", () => {
  test("forwards every optional AgentSession method", async () => {
    const session = new FakeSession();
    const wrapped = wrapSessionProvider("custom-claude", session);

    expect(await wrapped.steerActiveTurn?.("steer", { expectedTurnId: "turn-1" })).toEqual({
      status: "accepted",
    });
    expect(await wrapped.getFactorySessionGoal?.()).toEqual(GOAL_STATE);
    expect(
      await wrapped.transitionFactorySessionGoal?.({
        goalId: "goal-1",
        generation: 1,
        expectedRevision: 0,
        commandId: "pause-1",
        status: "paused",
      }),
    ).toEqual(GOAL_STATE);
    await expect(wrapped.failFactoryGoalSetup?.()).rejects.toThrow("setup failed");
    await wrapped.listCommands?.();
    await wrapped.setModel?.("sonnet");
    await wrapped.setThinkingOption?.("high");
    await wrapped.setFeature?.("feature-1", true);
    await wrapped.revertConversation?.({ messageId: "message-1" });
    await wrapped.revertFiles?.({ messageId: "message-1" });
    await wrapped.revertBoth?.({ messageId: "message-1" });
    const handler = wrapped.tryHandleOutOfBand?.("/compact");
    await handler?.run({ emit: () => {} });
    let persistenceUpdates = 0;
    const unsubscribe = wrapped.subscribePersistence?.(() => {
      persistenceUpdates++;
    });
    unsubscribe?.();
    expect(persistenceUpdates).toBe(1);

    expect(session.recordedCalls).toEqual([
      "steerActiveTurn",
      "getFactorySessionGoal",
      "transitionFactorySessionGoal",
      "failFactoryGoalSetup",
      "listCommands",
      "setModel",
      "setThinkingOption",
      "setFeature",
      "revertConversation",
      "revertFiles",
      "revertBoth",
      "tryHandleOutOfBand",
      "tryHandleOutOfBand.run",
      "subscribePersistence",
      "unsubscribePersistence",
    ]);
  });

  test("preserves managed Pi ownership, admission, goal controls and shutdown", async () => {
    const { pi, session, token, controls } = await createManagedPi();
    const wrapped = wrapSessionProvider("pi", session);
    const close = vi.spyOn(pi.latestSession(), "close");
    try {
      await expect(wrapped.interrupt({})).rejects.toThrow(/manager capability/);
      await expect(wrapped.close({})).rejects.toThrow(/manager capability/);
      await expect(wrapped.getFactorySessionGoal?.({})).rejects.toThrow(/manager capability/);
      let admissions = 0;
      expect(
        await wrapped.getFactorySessionGoal?.(token, () => {
          admissions++;
        }),
      ).toMatchObject({ status: "active", revision: 0 });
      expect(admissions).toBe(2);
      const transition = {
        goalId: "goal-1",
        generation: 1,
        expectedRevision: 0,
        commandId: "pause-1",
        status: "paused" as const,
      };
      await expect(wrapped.transitionFactorySessionGoal?.(transition, {})).rejects.toThrow(
        /manager capability/,
      );
      expect(await wrapped.transitionFactorySessionGoal?.(transition, token)).toMatchObject({
        status: "paused",
        revision: 1,
      });
      const beforeDenied = controls.length;
      const revoked = () => {
        throw new Error("owner revoked");
      };
      await expect(wrapped.getFactorySessionGoal?.(token, revoked)).rejects.toThrow(
        "owner revoked",
      );
      await expect(
        wrapped.transitionFactorySessionGoal?.(
          { ...transition, expectedRevision: 1 },
          token,
          revoked,
        ),
      ).rejects.toThrow("owner revoked");
      expect(controls).toHaveLength(beforeDenied);
      await wrapped.interrupt(token);
      expect(pi.latestSession().abortRequested).toBe(true);
      await wrapped.close(token);
      expect(close).toHaveBeenCalledOnce();
    } finally {
      await session.close(token);
    }
  });

  test("preserves managed Pi failed-setup fencing", async () => {
    const { pi, session, token } = await createManagedPi();
    const wrapped = wrapSessionProvider("pi", session);
    try {
      await expect(wrapped.failFactoryGoalSetup?.({})).rejects.toThrow(/manager capability/);
      await expect(wrapped.failFactoryGoalSetup?.(token)).rejects.toThrow(
        /PI_FACTORY_GOAL_CLEANUP_UNCONFIRMED/,
      );
      expect(wrapped.describePersistence()?.metadata?.runtimeCleanupUnconfirmed).toBe(true);
      await expect(wrapped.getFactorySessionGoal?.(token)).rejects.toThrow(
        /cleanup is unconfirmed/,
      );
      await expect(wrapped.close(token)).rejects.toThrow(/PI_FACTORY_GOAL_CLEANUP_UNCONFIRMED/);
    } finally {
      // FakePi owns no processes; failed setup deliberately retains its extension fixtures.
      for (const file of pi.recordedLaunches[0]?.extensionPaths ?? [])
        rmSync(dirname(file), { recursive: true, force: true });
    }
  });
});

async function createManagedPi() {
  const pi = new FakePi();
  const token = Object.freeze({});
  const goal: PiFactorySessionGoal = {
    version: 1,
    scope: "station",
    factoryId: "factory-1",
    stationId: "check",
    goalId: "goal-1",
    generation: 1,
    objective: "Inspect a controlled fixture",
    objectiveDigest: createHash("sha256").update("Inspect a controlled fixture").digest("hex"),
  };
  const controls: string[] = [];
  pi.queueSessionSetup((native) => {
    let status: FactorySessionGoalState["status"] = "active";
    let revision = 0;
    native.commands = [{ name: "openkals_factory_goal_v1", source: "extension" }];
    native.prompt = async (message) => {
      const prefix = "/openkals_factory_goal_v1 ";
      if (!message.startsWith(prefix))
        throw new Error("Model prompts are forbidden in this fixture");
      const payload = JSON.parse(
        Buffer.from(message.slice(prefix.length), "base64url").toString(),
      ) as {
        requestId: string;
        action: string;
        transition?: { status: typeof status; expectedRevision: number };
      };
      controls.push(payload.action);
      if (payload.transition) {
        status = payload.transition.status;
        revision = payload.transition.expectedRevision + 1;
      }
      native.emit({
        type: "extension_ui_request",
        id: payload.requestId,
        method: "notify",
        message: `OPENKALS_COMMAND_RESULT ${JSON.stringify({
          requestId: payload.requestId,
          ok: true,
          result: {
            ...GOAL_STATE,
            objectiveDigest: goal.objectiveDigest,
            sessionId: native.state.sessionId,
            status,
            revision,
          },
        })}`,
      });
      return { agentInvoked: false };
    };
  });
  const client = new PiRpcAgentClient({ logger: pino({ level: "silent" }), runtime: pi });
  const session = await client.createSession(
    { provider: "pi", cwd: "/tmp/provider-wrapper", providerOptions: { factorySessionGoal: goal } },
    {
      factorySessionToken: token,
      factorySessionReservation: { sessionDir: "/tmp", sessionId: "pi-session-1" },
    },
  );
  return { pi, session, token, controls };
}
