import { createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import { AgentManager, type AgentSessionHandoffInput } from "./agent-manager.js";
import { AgentStorage } from "./agent-storage.js";
import { FileAgentTimelineStore } from "./file-agent-timeline-store.js";
import { FactoryPiReservations } from "./factory-pi-reservations.js";
import { createFactoryWorkAuthorityRegistry } from "./factory-work-authority.js";
import { PiRpcAgentClient } from "./providers/pi/agent.js";
import { FakePi } from "./providers/pi/test-utils/fake-pi.js";
import { configureGoalBridge } from "./providers/pi/test-utils/factory-goal-bridge.js";
import {
  planNativeGoalRecovery,
  settleNativeGoalRecovery,
  type NativeGoalRecoveryPlan,
} from "./native-goal-recovery.js";

async function fixture(finalTokensUsed = 123) {
  const root = await mkdtemp(path.join(tmpdir(), "openfactory-pi-owned-handoff-")),
    logger = createTestLogger();
  const controls = createFactoryWorkAuthorityRegistry(),
    issued = controls.issuer.issue("plugin:software-factory");
  const objective = "Continue the existing approved station without replacing its goal";
  const goal = {
    version: 1 as const,
    scope: "station" as const,
    factoryId: "factory-one",
    stationId: "maker-one",
    generation: 1,
    goalId: "owner-goal-one",
    objective,
    objectiveDigest: createHash("sha256").update(objective).digest("hex"),
  };
  const trace: string[] = [],
    pi = new FakePi();
  pi.queueSessionSetup((native) => {
    const launch = pi.recordedLaunches.at(-1)!;
    native.state.sessionId = launch.argv[launch.argv.indexOf("--session-id") + 1]!;
    native.state.sessionFile = path.join(
      launch.argv[launch.argv.indexOf("--session-dir") + 1]!,
      "native-source.jsonl",
    );
    const usage = {
      kind: "recorded",
      version: 1,
      createdAtMs: 1_000_000,
      updatedAtMs: 1_002_000,
      tokensUsed: 123,
      runtimeMs: 1750,
    };
    configureGoalBridge(native, goal, usage);
    const prompt = native.prompt;
    native.prompt = async (text) => {
      const payload = JSON.parse(Buffer.from(text.split(" ")[1]!, "base64url").toString("utf8"));
      if (payload.action === "transition") usage.tokensUsed = finalTokensUsed;
      return prompt(text);
    };
    const close = native.close.bind(native);
    native.close = async () => {
      trace.push("source-close");
      await close();
    };
  });
  const clients = {
    ...createTestAgentClients(),
    pi: new PiRpcAgentClient({ logger, runtime: pi }),
  };
  const storage = new AgentStorage(path.join(root, "agents"), logger);
  const manager = new AgentManager({
    clients,
    registry: storage,
    durableTimelineStore: new FileAgentTimelineStore(path.join(root, "timelines")),
    logger,
    factoryWorkAuthorityVerifier: controls.verifier,
    factoryPiReservations: new FactoryPiReservations(root),
    providerDefinitions: { pi: { enabled: true, validateOptions: (options) => options } },
  });
  const source = await manager.createAgent(
    {
      provider: "pi",
      cwd: root,
      model: "fixture/cheap",
      openkalsTools: "none",
      providerOptions: {
        factorySessionGoal: goal,
        factorySessionAttempt: { version: 1, attemptId: "journal-attempt-one" },
        factoryGoalOwner: "plugin:software-factory",
      },
    },
    undefined,
    {
      workspaceId: "workspace-one",
      factoryGoalOwner: "plugin:software-factory",
      factoryWorkAuthority: issued.authority,
      labels: {
        "openkals.factory.id": goal.factoryId,
        "openkals.factory.station": goal.stationId,
        "openkals.factory.generation": "1",
        "openkals.recovery.scope": "factory",
        "openkals.recovery.owner-id": "station-owner",
        "openkals.recovery.plugin-id": "software-factory",
      },
    },
  );
  if (!source.session) throw Error("Expected managed source session");
  const session = source.session,
    observation = await session.inspectRecoveryGoal!();
  const planned = planNativeGoalRecovery(
    observation,
    { id: "canonical-owner-goal", revision: "1" },
    { goal: true, tokens: true },
  );
  if (planned.kind !== "ready") throw Error("Expected recorded native goal");
  let plan: NativeGoalRecoveryPlan = planned.plan;
  const abort = new AbortController(),
    journal = path.join(root, "owner-journal.json");
  let creations = 0,
    admissions = 0;
  clients.codex!.supportsNativeIntegrationPolicy = async () => true;
  const create = clients.codex!.createSession.bind(clients.codex!);
  clients.codex!.createSession = async (...args) => {
    creations++;
    trace.push("target-create");
    const target = await create(...args);
    target.restoreRecoveryGoal = async (input, admit) => {
      await admit();
      expect(input.plan.id).toBe("canonical-owner-goal");
      expect(input.plan.tokensUsed).toBe(finalTokensUsed);
      trace.push("target-goal");
    };
    return target;
  };
  const input: AgentSessionHandoffInput = {
    agentId: source.id,
    expectedSession: session,
    expectedUpdatedAt: source.updatedAt.getTime(),
    target: {
      provider: "codex",
      model: "gpt-6-luna",
      modeId: "full-access",
      nativeIntegrationPolicy: "explicit-only",
    },
    context: "Continue the same owner-approved goal and retained partial files.",
    openkalsTools: "none",
    signal: abort.signal,
    runOwner: {
      ownerId: "station-owner",
      pluginId: "software-factory",
      authority: issued.authority,
    },
    recoveryLabels: { "openkals.factory.generation": "2", "openkals.factory.class": "openai" },
    recoveryGoal: () => plan,
    recoveryGoalObservation: observation,
    factorySourceRecovery: {
      prepare: async () => {
        trace.push("owner-prepare");
        await writeFile(journal, JSON.stringify({ phase: "prepared", goalId: goal.goalId }));
        return {
          goalId: goal.goalId,
          generation: goal.generation,
          sessionId: session.id!,
          expectedRevision: 0,
          commandId: "durable-quota-pause",
          recoveryRevision: observation.revision!,
        };
      },
      paused: async (state) => {
        expect(state.status).toBe("paused");
        trace.push("owner-paused");
        await writeFile(journal, JSON.stringify({ phase: "paused", revision: state.revision }));
      },
    },
    sourceStopped: async (handle) => {
      expect(JSON.parse(await readFile(journal, "utf8"))).toEqual({ phase: "paused", revision: 1 });
      expect(trace).toEqual(["owner-prepare", "owner-paused", "source-close"]);
      const settled = settleNativeGoalRecovery(
        observation,
        plan,
        handle?.metadata?.recoveryGoalStopReceipt,
      );
      if (settled.kind !== "ready") throw Error("Expected settled final usage");
      plan = settled.plan;
      trace.push("usage-settled");
    },
    admit: async () => {
      admissions++;
      expect(
        (await storage.get(source.id))?.persistence?.metadata?.runtimeCleanupUnconfirmed,
      ).not.toBe(true);
      trace.push("target-admit");
      return { requestId: "acknowledged-continuation" };
    },
    verifyOwner: async () => !abort.signal.aborted,
  };
  return {
    root,
    goal,
    trace,
    manager,
    targetClient: clients.codex!,
    storage,
    source,
    session,
    input,
    pi,
    abort,
    issued,
    counts: () => ({ creations, admissions }),
    cleanup: async () => {
      manager.prepareForShutdown();
      for (const agent of manager.listAgents()) await manager.closeAgent(agent.id);
      await manager.flush();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test("a journal-authorized Pi source pauses and settles before an acknowledged same-chat continuation", async () => {
  const f = await fixture();
  try {
    const stop = f.session.prepareFactoryRecoveryStop!.bind(f.session);
    f.session.prepareFactoryRecoveryStop = async (...args) => {
      const cold = new AgentStorage(path.join(f.root, "agents"), createTestLogger());
      expect((await cold.get(f.source.id))?.persistence?.metadata).toMatchObject({
        runtimeCleanupUnconfirmed: true,
        runtimeSessionHandoffUnconfirmed: true,
      });
      return stop(...args);
    };
    expect(await f.manager.handoffAgentSession(f.input)).toEqual({
      kind: "started",
      agentId: f.source.id,
    });
    expect(f.trace).toEqual([
      "owner-prepare",
      "owner-paused",
      "source-close",
      "usage-settled",
      "target-admit",
      "target-create",
      "target-goal",
    ]);
    expect(f.manager.getAgent(f.source.id)?.provider).toBe("codex");
    expect(f.manager.getAgent(f.source.id)?.labels["openkals.factory.generation"]).toBe("2");
    expect(f.counts()).toEqual({ creations: 1, admissions: 1 });
    await f.manager.waitForAgentEvent(f.source.id, { timeoutMs: 1000 });
    await f.manager.runAgent(f.source.id, "Follow up in the retained conversation", {
      clientMessageId: "follow-up",
    });
  } finally {
    await f.cleanup();
  }
});

function gate() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

test.each([
  "missing-journal",
  "missing-observation",
  "missing-settlement",
  "revoked",
  "different-owner",
])("%s cannot bypass managed Pi ownership", async (kind) => {
  const f = await fixture();
  try {
    if (kind === "missing-journal") f.input.factorySourceRecovery = undefined;
    if (kind === "missing-observation") f.input.recoveryGoalObservation = undefined;
    if (kind === "missing-settlement") f.input.sourceStopped = undefined;
    if (kind === "revoked") f.issued.revoke();
    if (kind === "different-owner") f.input.runOwner!.ownerId = "another-owner";
    expect(() => f.manager.handoffAgentSession(f.input)).toThrow(/live journal owner/);
    expect(f.trace).toEqual([]);
    expect(f.counts()).toEqual({ creations: 0, admissions: 0 });
  } finally {
    await f.cleanup();
  }
});

test.each(["goal", "session", "revision", "observation", "pin"])(
  "a changed %s wins before native pause or shutdown",
  async (kind) => {
    const f = await fixture();
    try {
      const bridge = f.input.factorySourceRecovery!,
        prepare = bridge.prepare;
      bridge.prepare = async () => {
        const control = await prepare();
        if (!control) throw Error("Expected control");
        if (kind === "goal") control.goalId = "newer-goal";
        if (kind === "session") control.sessionId = "newer-session";
        if (kind === "revision") control.expectedRevision = 1;
        if (kind === "observation") control.recoveryRevision = "newer-observation";
        return control;
      };
      if (kind === "pin") f.input.verifyOwner = async () => false;
      expect(await f.manager.handoffAgentSession(f.input)).toEqual({ kind: "changed" });
      expect(f.trace).toEqual(["owner-prepare"]);
      expect(f.counts()).toEqual({ creations: 0, admissions: 0 });
    } finally {
      await f.cleanup();
    }
  },
);

test.each(["prepare", "pause", "settlement"])(
  "Stop during %s prevents target creation",
  async (phase) => {
    const f = await fixture(),
      entered = gate(),
      released = gate();
    const bridge = f.input.factorySourceRecovery!;
    let operation: Promise<unknown> | undefined;
    try {
      if (phase === "prepare") {
        const prepare = bridge.prepare;
        bridge.prepare = async () => {
          const result = await prepare();
          entered.release();
          await released.promise;
          return result;
        };
      } else if (phase === "pause") {
        const paused = bridge.paused;
        bridge.paused = async (state) => {
          await paused(state);
          entered.release();
          await released.promise;
        };
      } else {
        const settled = f.input.sourceStopped!;
        f.input.sourceStopped = async (handle) => {
          await settled(handle);
          entered.release();
          await released.promise;
        };
      }
      operation = f.manager.handoffAgentSession(f.input);
      await entered.promise;
      f.abort.abort();
      released.release();
      expect(await operation).toEqual({ kind: phase === "pause" ? "unconfirmed" : "changed" });
      expect(f.counts()).toEqual({ creations: 0, admissions: 0 });
      expect(f.trace.includes("source-close")).toBe(phase !== "prepare");
      if (phase === "pause")
        expect(
          (await new AgentStorage(path.join(f.root, "agents"), createTestLogger()).get(f.source.id))
            ?.persistence?.metadata?.runtimeCleanupUnconfirmed,
        ).toBe(true);
    } finally {
      released.release();
      await operation;
      await f.cleanup();
    }
  },
);

test("a lost journal pause ACK still stops Pi and retains a durable uncertainty fence", async () => {
  const f = await fixture();
  try {
    f.input.factorySourceRecovery!.paused = async () => {
      throw Error("Controlled lost journal ACK");
    };
    expect(await f.manager.handoffAgentSession(f.input)).toEqual({ kind: "unconfirmed" });
    expect(f.trace).toEqual(["owner-prepare", "source-close"]);
    expect(f.counts()).toEqual({ creations: 0, admissions: 0 });
    const cold = new AgentStorage(path.join(f.root, "agents"), createTestLogger());
    expect((await cold.get(f.source.id))?.persistence?.metadata).toMatchObject({
      runtimeCleanupUnconfirmed: true,
      runtimeSessionHandoffUnconfirmed: true,
    });
  } finally {
    await f.cleanup();
  }
});

test("a failed cleanup-hold write skips native pause and still physically closes the source", async () => {
  const f = await fixture();
  let failed = false;
  try {
    const apply = f.storage.applySnapshot.bind(f.storage);
    f.storage.applySnapshot = async (...args) => {
      if (
        !failed &&
        args[0].lifecycle === "closed" &&
        args[0].persistence?.metadata?.runtimeCleanupUnconfirmed === true
      ) {
        failed = true;
        throw Error("Controlled hold persistence failure");
      }
      return apply(...args);
    };
    expect(await f.manager.handoffAgentSession(f.input)).toEqual({ kind: "unconfirmed" });
    expect(failed).toBe(true);
    expect(f.trace).toEqual(["owner-prepare", "source-close"]);
    expect(f.session.describePersistence()?.metadata?.recoveryGoalStopReceipt).toBeUndefined();
    expect(f.counts()).toEqual({ creations: 0, admissions: 0 });
  } finally {
    await f.cleanup();
  }
});

test("a managed source cannot dispatch with a stale final token total", async () => {
  const f = await fixture(140);
  try {
    f.input.sourceStopped = async () => {};
    expect(await f.manager.handoffAgentSession(f.input)).toEqual({ kind: "changed" });
    expect(f.counts()).toEqual({ creations: 0, admissions: 0 });
  } finally {
    await f.cleanup();
  }
});

test("usage added during source pause reaches the destination goal without resetting its total", async () => {
  const f = await fixture(140);
  try {
    expect(await f.manager.handoffAgentSession(f.input)).toEqual({
      kind: "started",
      agentId: f.source.id,
    });
    expect(f.counts()).toEqual({ creations: 1, admissions: 1 });
  } finally {
    await f.cleanup();
  }
});

test("a newer Factory work request cancels pending recovery before touching native controls", async () => {
  const f = await fixture(),
    entered = gate(),
    released = gate();
  const read = f.session.getFactorySessionGoal!.bind(f.session);
  let operation: Promise<unknown> | undefined,
    nativeTouched = false;
  try {
    const prepare = f.input.factorySourceRecovery!.prepare;
    f.input.factorySourceRecovery!.prepare = async () => {
      const control = await prepare();
      entered.release();
      await released.promise;
      return control;
    };
    operation = f.manager.handoffAgentSession(f.input);
    await entered.promise;
    f.session.getFactorySessionGoal = async () => {
      nativeTouched = true;
      throw Error("New work reached native controls during recovery");
    };
    await expect(
      f.manager.startFactoryGoalTurn(
        f.source.id,
        {
          dispatchId: "new-user-dispatch",
          goalId: f.goal.goalId,
          generation: f.goal.generation,
          expectedRevision: 0,
          prompt: "The owner has a newer request",
          messageId: "new-user-message",
        },
        f.issued.authority,
      ),
    ).rejects.toThrow(/Model recovery was interrupted/);
    expect(nativeTouched).toBe(false);
    f.session.getFactorySessionGoal = read;
    released.release();
    expect(await operation).toEqual({ kind: "changed" });
    expect(f.counts()).toEqual({ creations: 0, admissions: 0 });
    expect(f.trace).toEqual(["owner-prepare"]);
  } finally {
    f.session.getFactorySessionGoal = read;
    released.release();
    await operation;
    await f.cleanup();
  }
});

test("a newer owner goal transition preserves its acknowledgement and invalidates recovery", async () => {
  const f = await fixture(),
    entered = gate(),
    released = gate();
  let operation: Promise<unknown> | undefined;
  try {
    const prepare = f.input.factorySourceRecovery!.prepare;
    f.input.factorySourceRecovery!.prepare = async () => {
      const control = await prepare();
      entered.release();
      await released.promise;
      return control;
    };
    operation = f.manager.handoffAgentSession(f.input);
    await entered.promise;
    expect(
      await f.manager.transitionFactorySessionGoal(
        f.source.id,
        {
          goalId: f.goal.goalId,
          generation: f.goal.generation,
          expectedRevision: 0,
          commandId: "new-owner-pause",
          status: "paused",
        },
        f.issued.authority,
      ),
    ).toMatchObject({ status: "paused", revision: 1 });
    released.release();
    expect(await operation).toEqual({ kind: "changed" });
    expect(f.counts()).toEqual({ creations: 0, admissions: 0 });
    expect(f.trace).toEqual(["owner-prepare"]);
  } finally {
    released.release();
    await operation;
    await f.cleanup();
  }
});

test.each(["owner", "goal"])(
  "a mismatched %s cannot interrupt another admitted source",
  async (kind) => {
    const f = await fixture(),
      entered = gate(),
      released = gate();
    let operation: Promise<unknown> | undefined;
    try {
      const prepare = f.input.factorySourceRecovery!.prepare;
      f.input.factorySourceRecovery!.prepare = async () => {
        const control = await prepare();
        entered.release();
        await released.promise;
        return control;
      };
      operation = f.manager.handoffAgentSession(f.input);
      await entered.promise;
      await expect(
        f.manager.startFactoryGoalTurn(
          f.source.id,
          {
            dispatchId: "unmatched-dispatch",
            goalId: kind === "goal" ? "other-goal" : f.goal.goalId,
            generation: f.goal.generation,
            expectedRevision: 0,
            prompt: "Mismatched work request",
          },
          kind === "owner" ? {} : f.issued.authority,
        ),
      ).rejects.toThrow(/another source or owner/);
      released.release();
      expect(await operation).toEqual({ kind: "started", agentId: f.source.id });
      expect(f.counts()).toEqual({ creations: 1, admissions: 1 });
    } finally {
      released.release();
      await operation;
      await f.cleanup();
    }
  },
);

test("a direct handoff cannot drop the source's implicit integration restriction", async () => {
  const f = await fixture();
  try {
    f.input.target.nativeIntegrationPolicy = undefined;
    expect(() => f.manager.handoffAgentSession(f.input)).toThrow(
      "cannot expand native integration discovery",
    );
    expect(f.trace).toEqual([]);
    expect(f.counts()).toEqual({ creations: 0, admissions: 0 });
  } finally {
    await f.cleanup();
  }
});

test("unverified destination integration isolation cannot pause or retire the source", async () => {
  const f = await fixture();
  try {
    f.targetClient.supportsNativeIntegrationPolicy = async () => false;
    await f.manager.handoffAgentSession(f.input);
    expect(f.trace).toEqual([]);
    expect(f.counts()).toEqual({ creations: 0, admissions: 0 });
    expect(f.manager.getAgent(f.source.id)?.session).toBe(f.session);
  } finally {
    await f.cleanup();
  }
});
