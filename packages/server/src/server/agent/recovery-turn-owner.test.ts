import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { AgentStorage } from "./agent-storage.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { expect, test, vi } from "vitest";
import { AgentManager } from "./agent-manager.js";
import type { AgentClient } from "./agent-sdk-types.js";
import { CodexAppServerAgentClient } from "./providers/codex-app-server-agent.js";
import {
  inspectRetainedRecoveryTurn,
  inspectRecoveryGoalSettlement,
  isRetainedGoalCompletion,
} from "./recovery-turn-owner.js";
import { parseStoredAgentRecord } from "./agent-storage.js";

function fixture() {
  const receipt = {
    version: 1,
    agentId: "agent",
    requestId: "continued-request",
    scopeKey: "agent:agent",
    taskId: "task",
    failureId: "quota",
    cwd: "/tmp/project",
    source: {
      binding: "codex/luna",
      nativeProvider: "codex",
      nativeSessionId: "source",
      stopped: true,
    },
    target: {
      binding: "claude/haiku",
      nativeProvider: "claude",
      nativeSessionId: "target",
      turnId: "target-turn",
      acknowledged: true,
    },
  };
  const result = {
    version: 1,
    agentId: "agent",
    requestId: receipt.requestId,
    nativeProvider: "claude",
    nativeSessionId: "target",
    turnId: "target-turn",
    outcome: "completed",
    resultText: '{"ok":true}',
    error: null,
  };
  const record = parseStoredAgentRecord({
    id: "agent",
    provider: "claude",
    cwd: receipt.cwd,
    createdAt: "2026-11-19T00:00:00.000Z",
    updatedAt: "2026-11-19T00:00:00.000Z",
    lastStatus: "closed",
    config: { model: "haiku" },
    persistence: { provider: "claude", sessionId: "target", metadata: {} },
    recoveryHandoffs: [receipt],
    recoveryTurnResults: [result],
    recoveryResultTimes: [{ requestId: receipt.requestId, observedAt: 1000 }],
    recoveryControlRevision: "intent-one",
    recoveryOwner: { requestId: receipt.requestId, revision: "intent-one", stopped: true },
  });
  return { receipt, result, record };
}
test("a closed unchanged owner exposes only its exact completed retained turn", () => {
  const f = fixture();
  expect(inspectRetainedRecoveryTurn(f.record, f.receipt.requestId)).toEqual({
    kind: "retained",
    receipt: f.result,
    observedAt: 1000,
    binding: "claude/haiku",
    cwd: "/tmp/project",
    goal: { kind: "none" },
  });
});

function goalFixture() {
  const f = fixture();
  const objective = "Keep the original station objective",
    digest = createHash("sha256").update(objective).digest("hex");
  f.receipt.target = { ...f.receipt.target, binding: "codex/luna", nativeProvider: "codex" };
  f.result.nativeProvider = "codex";
  const goal = {
    id: "factory/station",
    revision: "goal-revision-one",
    objectiveDigest: digest,
    tokenBudget: 1000,
    tokensUsed: 100,
    timeUsedSeconds: 5,
    nativeTokenBudget: 900,
  };
  const startup = { ...f.receipt, goal };
  const native = {
    kind: "recorded" as const,
    goal: {
      sessionId: "target",
      objective,
      status: "completed" as const,
      tokenBudget: 900,
      tokensUsed: 20,
      timeUsedSeconds: 2,
      createdAt: 1,
      updatedAt: 2,
    },
  };
  const lineage = {
    version: 1,
    plan: {
      id: goal.id,
      revision: goal.revision,
      objective,
      tokenBudget: 1000,
      tokensUsed: 100,
      timeUsedSeconds: 5,
      nativeTokenBudget: 900,
    },
    nativeSessionId: "target",
    nativeCreatedAt: 1,
  };
  f.record.provider = "codex";
  f.record.config = { model: "luna" };
  f.record.recoveryHandoffs = [startup];
  f.record.recoveryTurnResults = [f.result];
  const metadata = {
    codexRecoveryGoal: native,
    nativeGoalRecovery: lineage,
    recoveryGoalStopReceipt: {
      version: 1,
      revisionBefore: "native-revision",
      before: structuredClone(native),
      after: native,
    },
  };
  f.record.persistence = { provider: "codex", sessionId: "target", metadata };
  return { ...f, startup, native, lineage, metadata };
}
test("a completed native successor keeps the canonical goal identity and source plus target usage", () => {
  const f = goalFixture();
  expect(inspectRetainedRecoveryTurn(f.record, f.receipt.requestId)).toMatchObject({
    kind: "retained",
    goal: {
      kind: "completed",
      id: "factory/station",
      revision: "goal-revision-one",
      tokenBudget: 1000,
      tokensUsed: 120,
      timeUsedSeconds: 7,
    },
  });
});
test("confirmed shutdown of an active goal exposes completed output for settlement without pretending the goal completed", () => {
  const f = goalFixture();
  Object.assign(f.metadata.recoveryGoalStopReceipt.before.goal, { status: "active" });
  Object.assign(f.native.goal, { status: "paused" });
  expect(inspectRetainedRecoveryTurn(f.record, f.receipt.requestId)).toEqual({
    kind: "not_recorded",
    reason: "goal_not_completed",
  });
  expect(inspectRecoveryGoalSettlement(f.record, f.receipt.requestId)).toMatchObject({
    kind: "settlement_pending",
    receipt: f.result,
    binding: "codex/luna",
    goal: { kind: "paused", tokenBudget: 1000, tokensUsed: 120 },
  });
});
test.each([900, 901])(
  "native successor usage %i preserves the original cumulative token ceiling",
  (used) => {
    const f = goalFixture();
    f.native.goal.tokensUsed = used;
    const evidence = inspectRetainedRecoveryTurn(f.record, f.receipt.requestId);
    if (used === 900) {
      expect(evidence).toMatchObject({
        kind: "retained",
        goal: { tokenBudget: 1000, tokensUsed: 1000 },
      });
    } else {
      expect(evidence).toEqual({ kind: "not_recorded", reason: "goal_not_completed" });
    }
    expect(f.record.recoveryTurnResults).toEqual([f.result]);
  },
);
test.each([
  "Stop",
  "new request",
  "model",
  "workspace",
  "native identity",
  "archive",
  "missing close",
  "cleanup uncertainty",
  "pending startup",
  "unsettled goal",
  "missing owner",
  "future owner",
  "missing result",
  "failed result",
])("%s prevents retained work admission while preserving history", (kind) => {
  const f = fixture();
  if (kind === "Stop" || kind === "new request") f.record.recoveryControlRevision = "newer-intent";
  if (kind === "model") f.record.config = { model: "different-model" };
  if (kind === "workspace") f.record.workspaceId = "another-workspace";
  if (kind === "native identity") f.record.persistence!.sessionId = "another-session";
  if (kind === "archive") f.record.archivedAt = "2026-11-19T01:00:00.000Z";
  if (kind === "missing close")
    f.record.recoveryOwner = { requestId: f.receipt.requestId, revision: "intent-one" };
  if (kind === "cleanup uncertainty")
    f.record.persistence!.metadata = { runtimeCleanupUnconfirmed: true };
  if (kind === "pending startup")
    f.record.persistence!.metadata = { runtimeSessionHandoffUnconfirmed: true };
  if (kind === "unsettled goal")
    f.record.persistence!.metadata = { factoryNativeGoalUnsettled: true };
  if (kind === "missing owner") delete f.record.recoveryOwner;
  if (kind === "future owner") f.record.recoveryOwner = { futureVersion: 2 };
  if (kind === "missing result") delete f.record.recoveryTurnResults;
  if (kind === "failed result")
    f.record.recoveryTurnResults = [{ ...f.result, outcome: "failed", error: "Retained failure" }];
  const before = structuredClone(f.record);
  expect(inspectRetainedRecoveryTurn(f.record, f.receipt.requestId).kind).toBe("not_recorded");
  expect(f.record).toEqual(before);
});

function settlementManager(
  storage: AgentStorage,
  complete: NonNullable<AgentClient["completeStoppedRecoveryGoal"]>,
) {
  const client = new CodexAppServerAgentClient(createTestLogger());
  client.isAvailable = async () => true;
  client.supportsNativeIntegrationPolicy = async () => true;
  client.recoveryGoalSupport = async () => ({ goal: true, tokens: true });
  client.completeStoppedRecoveryGoal = complete;
  client.createSession = vi.fn(async () => {
    throw Error("Must not create a native conversation");
  });
  client.resumeSession = vi.fn(async () => {
    throw Error("Must not resume a native conversation");
  });
  client.fetchCatalog = vi.fn(async () => {
    throw Error("Must not probe model credentials");
  });
  return {
    manager: new AgentManager({
      clients: { codex: client },
      registry: storage,
      logger: createTestLogger(),
    }),
    client,
  };
}

test("a missing replacement result is recovered once under its closed owner without another model turn", async () => {
  await withPausedStore(
    async (storage, f) => {
      Object.assign(f.metadata.recoveryGoalStopReceipt.before.goal, { status: "completed" });
      Object.assign(f.native.goal, { status: "completed" });
      Object.assign(f.metadata, {
        codexRecoveryTurn: {
          version: 1,
          requestId: f.receipt.requestId,
          threadId: "target",
          turnId: "target-turn",
          nativeTurnId: "exact-native-turn",
          closedAt: 2000,
        },
      });
      f.record.recoveryTurnResults = [];
      f.record.recoveryResultTimes = [];
      await storage.upsert(f.record);
      const { manager, client } = settlementManager(storage, async () => {
        throw Error("Must not write a native goal");
      });
      const read = vi.fn<NonNullable<AgentClient["readStoppedRecoveryResult"]>>(async (input) => {
        await input.admission();
        expect(input.identity.nativeTurnId).toBe("exact-native-turn");
        return { resultText: '{"ok":true}', observedAt: 1000 };
      });
      client.readStoppedRecoveryResult = read;
      const input = { agentId: f.record.id, handoffRequestId: f.receipt.requestId };
      const [first, duplicate] = await Promise.all([
        manager.reconcileRecoveryResult(input),
        manager.reconcileRecoveryResult(input),
      ]);
      expect(first).toMatchObject({
        kind: "retained",
        goal: { tokensUsed: 120 },
        observedAt: 1000,
      });
      expect(duplicate).toEqual(first);
      expect(await manager.reconcileRecoveryResult(input)).toEqual(first);
      expect(read).toHaveBeenCalledOnce();
      expect(client.createSession).not.toHaveBeenCalled();
      expect(client.resumeSession).not.toHaveBeenCalled();
      expect(client.fetchCatalog).not.toHaveBeenCalled();
      const cold = new AgentStorage(path.join(f.record.cwd, "agents"), createTestLogger());
      expect(await cold.inspectRetainedRecoveryTurn(f.record.id, f.receipt.requestId)).toEqual(
        first,
      );
    },
    { missingResult: true },
  );
});

async function withMissingResultStore(
  run: (storage: AgentStorage, f: ReturnType<typeof goalFixture>) => Promise<void>,
  options?: { coworkerOwner?: true },
) {
  await withPausedStore(
    async (storage, f) => {
      Object.assign(f.metadata, {
        codexRecoveryTurn: {
          version: 1,
          requestId: f.receipt.requestId,
          threadId: "target",
          turnId: "target-turn",
          nativeTurnId: "exact-native-turn",
          closedAt: 2000,
        },
      });
      await storage.upsert(f.record);
      await run(storage, f);
    },
    { missingResult: true, ...options },
  );
}

test("native result recovery leaves a paused goal for separate checked settlement", async () => {
  await withMissingResultStore(async (storage, f) => {
    const complete = vi.fn(async () => {
      throw Error("No goal write during result inspection");
    });
    const { manager, client } = settlementManager(storage, complete);
    client.readStoppedRecoveryResult = async () => ({
      resultText: '{"ok":true}',
      observedAt: 1000,
    });
    await expect(
      manager.reconcileRecoveryResult({
        agentId: f.record.id,
        handoffRequestId: f.receipt.requestId,
      }),
    ).resolves.toEqual({ kind: "not_recorded", reason: "goal_not_completed" });
    expect(
      await storage.inspectRecoveryGoalSettlement(f.record.id, f.receipt.requestId),
    ).toMatchObject({
      kind: "settlement_pending",
      goal: { kind: "paused", tokensUsed: 120 },
      receipt: { resultText: '{"ok":true}' },
    });
    expect(complete).not.toHaveBeenCalled();
  });
});

test("ordinary clients cannot reconcile a coworker's native result through plugin authority", async () => {
  await withMissingResultStore(
    async (storage, f) => {
      const { manager, client } = settlementManager(storage, async () => {
        throw Error("No native write");
      });
      const read = vi.fn(async () => ({ resultText: '{"ok":true}', observedAt: 1000 }));
      client.readStoppedRecoveryResult = read;
      await expect(
        manager.reconcileRecoveryResult({
          agentId: f.record.id,
          handoffRequestId: f.receipt.requestId,
        }),
      ).rejects.toThrow("authority changed");
      expect(read).not.toHaveBeenCalled();
      expect((await storage.get(f.record.id))?.recoveryResultReconciliation).toBeUndefined();
    },
    { coworkerOwner: true },
  );
});

test.each([
  "native identity",
  "native thread",
  "harness turn",
  "closed acknowledgement",
  "goal budget",
  "native timestamp",
  "model pin",
  "Stop",
])("%s changes withhold native reconciliation before any provider read", async (mode) => {
  await withMissingResultStore(async (storage, f) => {
    if (mode === "native identity") delete f.record.persistence!.metadata!.codexRecoveryTurn;
    if (mode === "native thread")
      f.record.persistence!.metadata!.codexRecoveryTurn.threadId = "different-thread";
    if (mode === "harness turn")
      f.record.persistence!.metadata!.codexRecoveryTurn.turnId = "different-turn";
    if (mode === "closed acknowledgement")
      delete f.record.persistence!.metadata!.codexRecoveryTurn.closedAt;
    if (mode === "goal budget") f.native.goal.tokenBudget++;
    if (mode === "native timestamp") f.metadata.recoveryGoalStopReceipt.before.goal.updatedAt = 100;
    if (mode === "model pin") f.record.config = { ...f.record.config, model: "newer-model" };
    await storage.upsert(f.record);
    if (mode === "Stop") await storage.invalidateRecoveryControl(f.record.id);
    const { manager, client } = settlementManager(storage, async () => {
      throw Error("No native mutation");
    });
    const read = vi.fn(async () => ({ resultText: '{"ok":true}', observedAt: 1000 }));
    client.readStoppedRecoveryResult = read;
    await expect(
      manager.reconcileRecoveryResult({
        agentId: f.record.id,
        handoffRequestId: f.receipt.requestId,
      }),
    ).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
    expect(await storage.inspectRecoveryTurnResult(f.record.id, f.receipt.requestId)).toEqual({
      kind: "not_recorded",
      reason: "missing_receipt",
    });
  });
});

test("a failed retained result stays failed and never causes a native recovery read", async () => {
  await withMissingResultStore(async (storage, f) => {
    const failed = { ...f.result, outcome: "failed" as const, error: "Recorded native failure" };
    await storage.saveRecoveryTurnResult(failed, 1000);
    const { manager, client } = settlementManager(storage, async () => {
      throw Error("No native mutation");
    });
    const read = vi.fn(async () => ({ resultText: "fake success", observedAt: 1000 }));
    client.readStoppedRecoveryResult = read;
    await expect(
      manager.reconcileRecoveryResult({
        agentId: f.record.id,
        handoffRequestId: f.receipt.requestId,
      }),
    ).resolves.toEqual({ kind: "not_recorded", reason: "result_not_completed" });
    expect(read).not.toHaveBeenCalled();
    expect(await storage.inspectRecoveryTurnResult(f.record.id, f.receipt.requestId)).toEqual({
      kind: "recorded",
      receipt: failed,
    });
  });
});

test("unconfirmed native result inspection retains its durable fence across cold restart without replay", async () => {
  await withMissingResultStore(async (storage, f) => {
    const { manager, client } = settlementManager(storage, async () => {
      throw Error("No native mutation");
    });
    const read = vi.fn<NonNullable<AgentClient["readStoppedRecoveryResult"]>>(async (input) => {
      await input.admission();
      throw Error("Native result control cleanup is unconfirmed");
    });
    client.readStoppedRecoveryResult = read;
    const input = { agentId: f.record.id, handoffRequestId: f.receipt.requestId };
    await expect(manager.reconcileRecoveryResult(input)).rejects.toThrow("cleanup is unconfirmed");
    const cold = new AgentStorage(path.join(f.record.cwd, "agents"), createTestLogger());
    expect((await cold.get(f.record.id))?.persistence?.metadata).toMatchObject({
      runtimeCleanupUnconfirmed: true,
      runtimeSessionHandoffUnconfirmed: true,
    });
    const next = settlementManager(cold, async () => {
      throw Error("No native mutation");
    });
    next.client.readStoppedRecoveryResult = read;
    await expect(next.manager.reconcileRecoveryResult(input)).rejects.toThrow(
      "ownership is not confirmed",
    );
    expect(read).toHaveBeenCalledOnce();
  });
});

test("Stop during native result inspection revokes the claim without publishing late output", async () => {
  await withMissingResultStore(async (storage, f) => {
    const { manager, client } = settlementManager(storage, async () => {
      throw Error("No native mutation");
    });
    let entered!: () => void, release!: () => void;
    const ready = new Promise<void>((resolve) => {
        entered = resolve;
      }),
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
    client.readStoppedRecoveryResult = async (input) => {
      await input.admission();
      entered();
      await gate;
      await input.admission();
      return { resultText: '{"ok":true}', observedAt: 1000 };
    };
    const work = manager.reconcileRecoveryResult({
        agentId: f.record.id,
        handoffRequestId: f.receipt.requestId,
      }),
      failed = expect(work).rejects.toThrow("was stopped");
    await ready;
    const stop = manager.cancelAgentRun(f.record.id);
    release();
    await failed;
    await expect(stop).resolves.toEqual({ status: "refused" });
    expect(await storage.inspectRecoveryTurnResult(f.record.id, f.receipt.requestId)).toEqual({
      kind: "not_recorded",
      reason: "missing_receipt",
    });
  });
});

test("concurrent and repeated goal settlement completes one claimed native goal without conversation creation or resume", async () => {
  await withPausedStore(async (storage, f) => {
    const complete = vi.fn<NonNullable<AgentClient["completeStoppedRecoveryGoal"]>>(
      async (input) => {
        await input.admission();
        return { kind: "recorded", goal: { ...input.expected, status: "completed" } };
      },
    );
    const { manager, client } = settlementManager(storage, complete);
    const candidate = await storage.inspectRecoveryGoalSettlement(f.record.id, f.receipt.requestId);
    if (candidate.kind !== "settlement_pending") throw Error("Missing candidate");
    const input = {
      agentId: f.record.id,
      handoffRequestId: f.receipt.requestId,
      fence: candidate.fence,
    };
    const [first, duplicate] = await Promise.all([
      manager.completeRecoveryGoal(input),
      manager.completeRecoveryGoal(input),
    ]);
    expect(first).toMatchObject({ kind: "retained", goal: { kind: "completed", tokensUsed: 120 } });
    expect(duplicate).toEqual(first);
    expect(await manager.completeRecoveryGoal(input)).toEqual(first);
    expect(complete).toHaveBeenCalledOnce();
    expect(client.createSession).not.toHaveBeenCalled();
    expect(client.resumeSession).not.toHaveBeenCalled();
    expect(client.fetchCatalog).not.toHaveBeenCalled();
  });
});

test("unconfirmed native control cleanup withholds completion and cannot replay its claim", async () => {
  await withPausedStore(async (storage, f) => {
    const complete = vi.fn<NonNullable<AgentClient["completeStoppedRecoveryGoal"]>>(
      async (input) => {
        await input.admission();
        throw Error("Native control cleanup is unconfirmed");
      },
    );
    const { manager } = settlementManager(storage, complete);
    const candidate = await storage.inspectRecoveryGoalSettlement(f.record.id, f.receipt.requestId);
    if (candidate.kind !== "settlement_pending") throw Error("Missing candidate");
    const input = {
      agentId: f.record.id,
      handoffRequestId: f.receipt.requestId,
      fence: candidate.fence,
    };
    await expect(manager.completeRecoveryGoal(input)).rejects.toThrow("cleanup is unconfirmed");
    await expect(manager.completeRecoveryGoal(input)).rejects.toThrow("candidate changed");
    expect(complete).toHaveBeenCalledOnce();
    expect(await manager.inspectRetainedRecoveryTurn(f.record.id, f.receipt.requestId)).toEqual({
      kind: "not_recorded",
      reason: "runtime_unconfirmed",
    });
    expect(await storage.inspectRecoveryTurnResult(f.record.id, f.receipt.requestId)).toMatchObject(
      { kind: "recorded", receipt: f.result },
    );
  });
});

test("public Stop revokes a pending control operation before another native mutation", async () => {
  await withPausedStore(async (storage, f) => {
    let started!: () => void, release!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const complete = vi.fn<NonNullable<AgentClient["completeStoppedRecoveryGoal"]>>(
      async (input) => {
        await input.admission();
        started();
        await gate;
        await input.admission();
        return { kind: "recorded", goal: { ...input.expected, status: "completed" } };
      },
    );
    const { manager } = settlementManager(storage, complete);
    const candidate = await storage.inspectRecoveryGoalSettlement(f.record.id, f.receipt.requestId);
    if (candidate.kind !== "settlement_pending") throw Error("Missing candidate");
    const work = manager.completeRecoveryGoal({
      agentId: f.record.id,
      handoffRequestId: f.receipt.requestId,
      fence: candidate.fence,
    });
    const failed = expect(work).rejects.toThrow("authority changed or was stopped");
    await ready;
    const stop = manager.cancelAgentRun(f.record.id);
    release();
    await failed;
    await expect(stop).resolves.toEqual({ status: "refused" });
    expect(complete).toHaveBeenCalledOnce();
    expect(await manager.inspectRetainedRecoveryTurn(f.record.id, f.receipt.requestId)).toEqual({
      kind: "not_recorded",
      reason: "ownership_changed",
    });
  });
});

test("a coworker's native goal cannot be completed through an ordinary client connection", async () => {
  await withPausedStore(
    async (storage, f) => {
      const complete = vi.fn<NonNullable<AgentClient["completeStoppedRecoveryGoal"]>>(async () => {
        throw Error("Must not reach native control");
      });
      const { manager } = settlementManager(storage, complete);
      const candidate = await storage.inspectRecoveryGoalSettlement(
        f.record.id,
        f.receipt.requestId,
      );
      if (candidate.kind !== "settlement_pending") throw Error("Missing candidate");
      await expect(
        manager.completeRecoveryGoal({
          agentId: f.record.id,
          handoffRequestId: f.receipt.requestId,
          fence: candidate.fence,
        }),
      ).rejects.toThrow("authority changed or was stopped");
      expect(complete).not.toHaveBeenCalled();
      expect((await storage.get(f.record.id))?.recoveryGoalSettlement).toBeUndefined();
    },
    { coworkerOwner: true },
  );
});

test("a newer model selection cannot retain the old native settlement claim", async () => {
  await withPausedStore(async (storage, f) => {
    const candidate = await storage.inspectRecoveryGoalSettlement(f.record.id, f.receipt.requestId);
    if (candidate.kind !== "settlement_pending") throw Error("Missing candidate");
    const claim = await storage.claimRecoveryGoalSettlement(
      f.record.id,
      f.receipt.requestId,
      candidate.fence,
    );
    const current = await storage.get(f.record.id);
    await storage.upsert({
      ...current!,
      config: { ...current!.config, model: "another-selected-model" },
    });
    await expect(storage.assertRecoveryGoalSettlement(f.record.id, claim)).rejects.toThrow(
      "no longer owns",
    );
    expect(
      (await storage.get(f.record.id))?.persistence?.metadata?.runtimeSessionHandoffUnconfirmed,
    ).toBe(true);
  });
});

test("Stop during control cleanup withholds the result until its revocation is durable", async () => {
  await withPausedStore(async (storage, f) => {
    let releaseCleanup!: () => void, releaseRevocation!: () => void, started!: () => void;
    const cleanup = new Promise<void>((resolve) => {
      releaseCleanup = resolve;
    });
    const revocation = new Promise<void>((resolve) => {
      releaseRevocation = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const invalidate = storage.invalidateRecoveryControl.bind(storage);
    storage.invalidateRecoveryControl = async (id) => {
      await revocation;
      await invalidate(id);
    };
    const finish = vi.spyOn(storage, "finishRecoveryGoalSettlement");
    const complete = vi.fn<NonNullable<AgentClient["completeStoppedRecoveryGoal"]>>(
      async (input) => {
        await input.admission();
        started();
        await cleanup;
        return { kind: "recorded", goal: { ...input.expected, status: "completed" } };
      },
    );
    const { manager } = settlementManager(storage, complete);
    const candidate = await storage.inspectRecoveryGoalSettlement(f.record.id, f.receipt.requestId);
    if (candidate.kind !== "settlement_pending") throw Error("Missing candidate");
    const work = manager.completeRecoveryGoal({
      agentId: f.record.id,
      handoffRequestId: f.receipt.requestId,
      fence: candidate.fence,
    });
    await ready;
    const stopping = manager.cancelAgentRun(f.record.id);
    releaseCleanup();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(finish).not.toHaveBeenCalled();
    expect(await manager.inspectRetainedRecoveryTurn(f.record.id, f.receipt.requestId)).toEqual({
      kind: "not_recorded",
      reason: "ownership_changed",
    });
    releaseRevocation();
    await expect(work).resolves.toEqual({ kind: "not_recorded", reason: "ownership_changed" });
    await expect(stopping).resolves.toEqual({ status: "settled" });
    expect(finish).toHaveBeenCalledOnce();
  });
});
test.each([
  "new goal revision",
  "changed objective",
  "unknown native goal",
  "paused native goal",
  "changed native budget",
  "backwards usage",
  "missing stop receipt",
  "changed native generation",
])("%s withholds native reattachment without resetting a goal or counters", (kind) => {
  const f = goalFixture();
  if (kind === "new goal revision") f.lineage.plan.revision = "newer-goal-revision";
  if (kind === "changed objective") f.native.goal.objective = "Different goal";
  if (kind === "unknown native goal")
    delete (f.metadata as { codexRecoveryGoal?: unknown }).codexRecoveryGoal;
  if (kind === "paused native goal") Object.assign(f.native.goal, { status: "paused" });
  if (kind === "changed native budget") f.native.goal.tokenBudget = 1000;
  if (kind === "backwards usage") f.metadata.recoveryGoalStopReceipt.before.goal.tokensUsed = 30;
  if (kind === "missing stop receipt")
    delete (f.metadata as { recoveryGoalStopReceipt?: unknown }).recoveryGoalStopReceipt;
  if (kind === "changed native generation") f.lineage.nativeCreatedAt = 10;
  expect(inspectRetainedRecoveryTurn(f.record, f.receipt.requestId)).toEqual({
    kind: "not_recorded",
    reason: "goal_not_completed",
  });
});
test("only completion of the exact captured goal preserves the owner stamp", () => {
  const f = goalFixture();
  const command = {
    operation: "complete",
    goalId: f.receipt.requestId,
    objective: f.lineage.plan.objective,
  };
  const prompt = (value: unknown) => `/openkals_factory_codex_goal_v1 ${JSON.stringify(value)}`;
  expect(isRetainedGoalCompletion(f.record, prompt(command))).toBe(true);
  for (const value of [
    { ...command, operation: "start" },
    { ...command, goalId: "another-goal" },
    { ...command, objective: "another-objective" },
  ])
    expect(isRetainedGoalCompletion(f.record, prompt(value))).toBe(false);
  f.record.recoveryControlRevision = "newer-intent";
  expect(isRetainedGoalCompletion(f.record, prompt(command))).toBe(false);
});

async function withPausedStore(
  run: (storage: AgentStorage, f: ReturnType<typeof goalFixture>) => Promise<void>,
  options?: { coworkerOwner?: true; missingResult?: true },
) {
  const root = await mkdtemp(path.join(tmpdir(), "recovery-goal-settlement-"));
  try {
    const f = goalFixture();
    f.record.cwd = root;
    f.startup.cwd = root;
    f.record.config = {
      ...f.record.config,
      nativeIntegrationPolicy: "explicit-only",
      openkalsTools: "none",
    };
    Object.assign(f.metadata.recoveryGoalStopReceipt.before.goal, { status: "active" });
    Object.assign(f.native.goal, { status: "paused" });
    if (options?.coworkerOwner)
      Object.assign(f.startup, {
        owner: { kind: "coworker", pluginId: "software-factory", ownerId: "captured-coworker" },
      });
    if (options?.missingResult) {
      f.record.recoveryTurnResults = [];
      f.record.recoveryResultTimes = [];
    }
    const storage = new AgentStorage(path.join(root, "agents"), createTestLogger());
    await storage.upsert(f.record);
    await run(storage, f);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("a settlement claim durably fences generic startup until exact native completion is saved", async () => {
  await withPausedStore(async (storage, f) => {
    const candidate = await storage.inspectRecoveryGoalSettlement(f.record.id, f.receipt.requestId);
    expect(candidate.kind).toBe("settlement_pending");
    if (candidate.kind !== "settlement_pending") throw Error("Missing candidate");
    const claim = await storage.claimRecoveryGoalSettlement(
      f.record.id,
      f.receipt.requestId,
      candidate.fence,
    );
    expect(await storage.inspectRetainedRecoveryTurn(f.record.id, f.receipt.requestId)).toEqual({
      kind: "not_recorded",
      reason: "runtime_unconfirmed",
    });
    await storage.assertRecoveryGoalSettlement(f.record.id, claim);
    await storage.finishRecoveryGoalSettlement(f.record.id, claim, {
      kind: "recorded",
      goal: { ...f.native.goal, status: "completed" },
    });
    expect(
      await storage.inspectRetainedRecoveryTurn(f.record.id, f.receipt.requestId),
    ).toMatchObject({ kind: "retained", goal: { kind: "completed", tokensUsed: 120 } });
    expect(
      (await storage.get(f.record.id))?.persistence?.metadata?.runtimeSessionHandoffUnconfirmed,
    ).toBeUndefined();
  });
});

test("Stop revokes a pending native completion claim and preserved closure cannot restore admission", async () => {
  await withPausedStore(async (storage, f) => {
    const candidate = await storage.inspectRecoveryGoalSettlement(f.record.id, f.receipt.requestId);
    if (candidate.kind !== "settlement_pending") throw Error("Missing candidate");
    const claim = await storage.claimRecoveryGoalSettlement(
      f.record.id,
      f.receipt.requestId,
      candidate.fence,
    );
    await storage.invalidateRecoveryControl(f.record.id);
    await expect(storage.assertRecoveryGoalSettlement(f.record.id, claim)).rejects.toThrow(
      "no longer owns",
    );
    await storage.finishRecoveryGoalSettlement(f.record.id, claim, {
      kind: "recorded",
      goal: { ...f.native.goal, status: "completed" },
    });
    expect(await storage.inspectRetainedRecoveryTurn(f.record.id, f.receipt.requestId)).toEqual({
      kind: "not_recorded",
      reason: "ownership_changed",
    });
    expect(await storage.inspectRecoveryTurnResult(f.record.id, f.receipt.requestId)).toMatchObject(
      { kind: "recorded", receipt: f.result },
    );
  });
});

test.each(["tokens", "native goal", "budget"])(
  "settlement cannot replace the saved %s and an unconfirmed write retains its fence",
  async (kind) => {
    await withPausedStore(async (storage, f) => {
      const candidate = await storage.inspectRecoveryGoalSettlement(
        f.record.id,
        f.receipt.requestId,
      );
      if (candidate.kind !== "settlement_pending") throw Error("Missing candidate");
      const claim = await storage.claimRecoveryGoalSettlement(
        f.record.id,
        f.receipt.requestId,
        candidate.fence,
      );
      const goal = { ...f.native.goal, status: "completed" as const };
      if (kind === "tokens") goal.tokensUsed = 0;
      if (kind === "native goal") goal.createdAt++;
      if (kind === "budget") goal.tokenBudget++;
      await expect(
        storage.finishRecoveryGoalSettlement(f.record.id, claim, { kind: "recorded", goal }),
      ).rejects.toThrow("identity, budget or usage");
      expect(
        (await storage.get(f.record.id))?.persistence?.metadata?.runtimeSessionHandoffUnconfirmed,
      ).toBe(true);
    });
  },
);
