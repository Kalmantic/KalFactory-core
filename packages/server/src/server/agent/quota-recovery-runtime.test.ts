import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import { AgentManager } from "./agent-manager.js";
import { AgentStorage } from "./agent-storage.js";
import { FileAgentTimelineStore } from "./file-agent-timeline-store.js";
import { startAgentRun } from "./agent-prompt.js";
import { cancelAgentRunCommand } from "./lifecycle-command.js";
import { QuotaRecoveryRuntime } from "./quota-recovery-runtime.js";
import type { ProviderSnapshotEntry, AgentRecoveryGoalObservation } from "./agent-sdk-types.js";
import type {
  AgentRecoveryOwnerRequest,
  RecoveryConstraints,
  RecoveryTargetEnforcement,
} from "@openkals/plugin/server";
import { FileQuotaRecoveryStore } from "./quota-recovery.js";
import { createFactoryWorkAuthorityRegistry } from "./factory-work-authority.js";
import { createQuotaRecoveryOwners } from "./quota-recovery-owner.js";
import { AgentOwnerRecoverQuotaResultSchema } from "@openkals/protocol/messages";

function gate() {
  let release: () => void = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

interface FixtureOptions {
  nativeIntegrationPolicy?: "explicit-only";
  integrationPolicySupported?: boolean;
  nativeGoal?: AgentRecoveryGoalObservation;
  error?: string;
  failureCode?: string;
  outputSchema?: Record<string, unknown>;
  authStatus?: ProviderSnapshotEntry["authStatus"];
  credentialedModelIds?: string[];
  targetAllowed?: boolean;
  labels?: Record<string, string>;
  targetFailure?: string;
  owner?: {
    constraints?: RecoveryConstraints;
    enforcements?: RecoveryTargetEnforcement[];
    allowedModels?: string[];
    rejectAdmit?: boolean;
    rejectSettle?: boolean;
    holdSettle?: boolean;
  };
  holdReplacement?: boolean;
  holdTargetCreate?: boolean;
  recoverNativeGoals?: {
    finalTokens: number;
    holdRestore?: boolean;
    activationStartsTurn?: boolean;
  };
  untrustedOwnerAuthority?: boolean;
}

async function fixture(options: FixtureOptions = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "openfactory-quota-background-"));
  const logger = createTestLogger();
  const clients = createTestAgentClients({
    holdTurnAfterStart: () => options.holdReplacement === true,
  });
  const authorities = createFactoryWorkAuthorityRegistry();
  const ownerCalls: AgentRecoveryOwnerRequest[] = [];
  const ownerListeners = new Set<(id: string) => void>();
  const owner = {
    stopped: false,
    entered: gate(),
    admission: gate(),
    settling: gate(),
    receipt: gate(),
    admitted: false,
    reload: () => ownerListeners.forEach((listener) => listener("software-factory")),
  };
  if (options.integrationPolicySupported !== undefined)
    clients.codex!.supportsNativeIntegrationPolicy = async () =>
      options.integrationPolicySupported!;
  const create = clients.claude!.createSession.bind(clients.claude!);
  let stopped = false;
  clients.claude!.createSession = async (...args) => {
    const session = await create(...args);
    if (options.nativeGoal) session.inspectRecoveryGoal = async () => options.nativeGoal!;
    if (options.nativeGoal?.revision)
      session.getRecoveryGoalRevision = () => options.nativeGoal!.revision!;
    const close = session.close.bind(session);
    const describe = session.describePersistence.bind(session);
    session.describePersistence = () => {
      const handle = describe(),
        goal = options.nativeGoal;
      if (!handle || !stopped || !options.recoverNativeGoals || goal?.kind !== "recorded")
        return handle;
      return {
        ...handle,
        metadata: {
          ...handle.metadata,
          recoveryGoalStopReceipt: {
            version: 1,
            revisionBefore: goal.revision,
            before: goal,
            after: {
              kind: "recorded",
              goal: {
                ...goal.goal,
                status: "paused",
                tokensUsed: options.recoverNativeGoals.finalTokens,
              },
            },
          },
        },
      };
    };
    session.startTurn = async () => {
      throw new Error(options.error ?? "Usage limit reached");
    };
    session.close = async () => {
      await close();
      stopped = true;
    };
    if (options.failureCode) {
      const listeners = new Set<Parameters<typeof session.subscribe>[0]>();
      session.subscribe = (callback) => {
        listeners.add(callback);
        return () => listeners.delete(callback);
      };
      session.startTurn = async () => {
        const turnId = "coded-source-quota";
        setTimeout(() => {
          for (const listener of listeners)
            listener({
              type: "turn_failed",
              provider: "claude",
              turnId,
              code: options.failureCode,
              error: "Model usage limit exceeded",
            });
        }, 0);
        return { turnId };
      };
    }
    return session;
  };
  let targetStarts = 0;
  let finalStarts = 0;
  let context = "";
  let continuationOutputSchema: unknown;
  const restoredGoals: unknown[] = [];
  const goalRestoring = gate(),
    goalRestored = gate();
  if (options.recoverNativeGoals)
    clients.codex!.recoveryGoalSupport = async () => ({
      goal: true,
      tokens: true,
      activationStartsTurn: options.recoverNativeGoals?.activationStartsTurn,
    });
  const targetCreate = clients.codex!.createSession.bind(clients.codex!);
  const targetCreating = gate(),
    targetCreation = gate();
  clients.codex!.createSession = async (...args) => {
    if (options.holdTargetCreate) {
      targetCreating.release();
      await targetCreation.promise;
    }
    const session = await targetCreate(...args);
    if (options.recoverNativeGoals)
      session.restoreRecoveryGoal = async (input, admission) => {
        goalRestoring.release();
        if (options.recoverNativeGoals?.holdRestore) await goalRestored.promise;
        await admission();
        restoredGoals.push(structuredClone(input));
      };
    const start = session.startTurn.bind(session);
    session.startTurn = async (prompt, ...rest) => {
      expect(stopped).toBe(true);
      if (options.owner) expect(owner.admitted).toBe(true);
      targetStarts++;
      continuationOutputSchema = rest[0]?.outputSchema;
      context = typeof prompt === "string" ? prompt : JSON.stringify(prompt);
      if (options.targetFailure) throw new Error(options.targetFailure);
      return start(prompt, ...rest);
    };
    return session;
  };
  const finalCreate = clients.opencode!.createSession.bind(clients.opencode!);
  clients.opencode!.createSession = async (...args) => {
    const session = await finalCreate(...args);
    const start = session.startTurn.bind(session);
    session.startTurn = (...params) => {
      finalStarts++;
      return start(...params);
    };
    return session;
  };
  const manager = new AgentManager({
    clients,
    registry: new AgentStorage(path.join(root, "agents"), logger),
    durableTimelineStore: new FileAgentTimelineStore(path.join(root, "timelines")),
    logger,
    factoryWorkAuthorityVerifier: options.untrustedOwnerAuthority
      ? createFactoryWorkAuthorityRegistry().verifier
      : authorities.verifier,
  });
  const entered = gate(),
    catalog = gate();
  let providerReads = 0;
  const runtime = new QuotaRecoveryRuntime({
    manager,
    home: root,
    logger,
    factoryAuthorities: authorities.verifier,
    owners: options.owner
      ? createQuotaRecoveryOwners({
          authorities: authorities.issuer,
          plugins: {
            listPlugins: () => [{ id: "software-factory", status: "running" }],
            subscribe: (listener) => {
              ownerListeners.add(listener);
              return () => ownerListeners.delete(listener);
            },
            invokePluginRpc: async (_id, _method, raw) => {
              const input = raw as AgentRecoveryOwnerRequest;
              ownerCalls.push(input);
              if (input.operation === "verify" && owner.stopped)
                return { kind: "blocked", reason: "canceled", message: "Factory Stop won." };
              if (input.operation === "admit") {
                owner.entered.release();
                await owner.admission.promise;
                if (options.owner?.rejectAdmit)
                  return { kind: "blocked", reason: "canceled", message: "Owner stopped." };
                owner.admitted = true;
              }
              if (input.operation === "settle") {
                owner.settling.release();
                if (options.owner?.holdSettle) await owner.receipt.promise;
                if (options.owner?.rejectSettle) throw new Error("Owner receipt write failed");
                return { kind: "recorded" };
              }
              return {
                kind: "ready",
                revision: "captured-role-and-workspace",
                allowedModels: options.owner?.allowedModels ?? null,
                constraints: options.owner?.constraints,
                enforcements: options.owner?.enforcements,
              };
            },
          },
        })
      : undefined,
    providers: async () => {
      providerReads++;
      entered.release();
      await catalog.promise;
      return [
        {
          provider: "codex",
          enabled: true,
          status: "ready",
          authStatus: options.authStatus ?? "authenticated",
          credentialedModelIds: options.credentialedModelIds,
          models: [{ provider: "codex", id: "gpt-6-luna", label: "Luna" }],
        },
        {
          provider: "opencode",
          enabled: true,
          status: "ready",
          authStatus: options.authStatus ?? "authenticated",
          models: [{ provider: "opencode", id: "muse", label: "Muse" }],
        },
      ];
    },
    target: ({ binding }) =>
      options.targetAllowed === false
        ? null
        : {
            ...binding,
            modeId: "full-access",
            thinkingOptionId: "low",
            nativeIntegrationPolicy: options.nativeIntegrationPolicy,
          },
  });
  const source = await manager.createAgent(
    {
      provider: "claude",
      cwd: root,
      model: "claude-haiku-4-5",
      modeId: "bypassPermissions",
      systemPrompt: "Keep the approved role.",
      nativeIntegrationPolicy: options.nativeIntegrationPolicy,
    },
    undefined,
    { workspaceId: "original-project", openkalsTools: "none", labels: options.labels },
  );
  const failed = gate();
  const unsubscribe = manager.subscribe(
    (event) => {
      if (
        event.type === "agent_stream" &&
        event.agentId === source.id &&
        event.event.type === "turn_failed"
      )
        failed.release();
    },
    { replayState: false },
  );
  return {
    root,
    manager,
    runtime,
    source,
    entered,
    catalog,
    failed,
    owner,
    ownerCalls,
    restoredGoals,
    goalRestoring,
    goalRestored,
    factoryAuthority: authorities.issuer.issue("plugin:software-factory").authority,
    targetCreating,
    targetCreation,
    counts: () => ({ targetStarts, providerReads, context, continuationOutputSchema }),
    finalStarts: () => finalStarts,
    start: (prompt: string, requestId = "original-request") =>
      startAgentRun(manager, source.id, prompt, logger, {
        runOptions: {
          clientMessageId: requestId,
          messageAuthor: { kind: "user", label: "Owner" },
          outputSchema: options.outputSchema,
        },
      }),
    cancel: () => cancelAgentRunCommand({ agentManager: manager, logger }, source.id),
    cleanup: async () => {
      catalog.release();
      targetCreation.release();
      goalRestored.release();
      owner.admission.release();
      owner.receipt.release();
      runtime.dispose();
      unsubscribe();
      manager.prepareForShutdown();
      await runtime.flush();
      for (const agent of manager.listAgents()) await manager.closeAgent(agent.id);
      await manager.flushForShutdown();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test("a quota failure recovers in the background without a viewing client and retains the rejected request", async () => {
  const f = await fixture();
  try {
    await f.start("Finish the original task; preserve my files and budget.");
    await f.failed.promise;
    await f.entered.promise;
    f.catalog.release();
    await f.runtime.flush();
    expect(f.counts().targetStarts).toBe(1);
    expect(f.counts().context).toContain("Finish the original task; preserve my files and budget.");
    expect(f.manager.getAgent(f.source.id)).toMatchObject({
      provider: "codex",
      workspaceId: "original-project",
      config: {
        model: "gpt-6-luna",
        systemPrompt: "Keep the approved role.",
        openkalsTools: "none",
      },
    });
    await f.manager.waitForAgentEvent(f.source.id, { signal: AbortSignal.timeout(2000) });
    const history = await f.manager.getTimelineRows(f.source.id);
    expect(
      history.filter(
        (row) =>
          row.item.type === "user_message" && row.item.clientMessageId === "original-request",
      ),
    ).toHaveLength(1);
    expect(
      history.find(
        (row) =>
          row.item.type === "user_message" && row.item.clientMessageId === "original-request",
      )?.item,
    ).toMatchObject({ messageId: "original-request", author: { kind: "user", label: "Owner" } });
    await f.manager.getTimelineRows(f.source.id);
    await f.runtime.flush();
    expect(f.counts().targetStarts).toBe(1);
  } finally {
    await f.cleanup();
  }
});

test("quota continuation retains the failed turn's recorded output contract", async () => {
  const outputSchema = {
    type: "object",
    additionalProperties: false,
    properties: { verdict: { type: "string", enum: ["reject"] } },
    required: ["verdict"],
  };
  const f = await fixture({ outputSchema });
  try {
    await f.start("Review the capture without accepting missing evidence.");
    await f.failed.promise;
    await f.entered.promise;
    f.catalog.release();
    await f.runtime.flush();
    expect(f.counts().targetStarts).toBe(1);
    expect(f.counts().continuationOutputSchema).toEqual(outputSchema);
    const cold = new FileAgentTimelineStore(path.join(f.root, "timelines"));
    const rows = await cold.getCommittedRows(f.source.id);
    expect(
      rows.find(
        ({ item }) => item.type === "user_message" && item.clientMessageId === "original-request",
      )?.item,
    ).toMatchObject({ outputSchema });
    expect(f.counts().context).toContain(JSON.stringify(outputSchema));
  } finally {
    await f.cleanup();
  }
});

test("an automatic native goal cannot discard the failed task's output schema before source shutdown", async () => {
  const f = await fixture({
    outputSchema: { type: "object" },
    nativeGoal: {
      kind: "recorded",
      revision: "source-goal-1",
      goal: {
        sessionId: "source-thread",
        objective: "Finish the approved report",
        status: "usage_limited",
        tokenBudget: 1000,
        tokensUsed: 700,
        timeUsedSeconds: 12,
        createdAt: 100,
        updatedAt: 110,
      },
    },
    recoverNativeGoals: { finalTokens: 760, activationStartsTurn: true },
  });
  try {
    await f.start("Finish the approved report");
    await f.failed.promise;
    await f.entered.promise;
    f.catalog.release();
    await f.runtime.flush();
    expect(f.counts().targetStarts).toBe(0);
    expect(f.restoredGoals).toEqual([]);
    expect(f.manager.getAgent(f.source.id)).toMatchObject({
      provider: "claude",
      lifecycle: "error",
    });
    expect(f.manager.getAgent(f.source.id)?.session).not.toBeNull();
    const ledger = await new FileQuotaRecoveryStore(path.join(f.root, "quota-recovery")).get(
      `agent:${f.source.id}`,
    );
    expect(ledger).toMatchObject({ phase: "blocked", reason: "limits_not_checked" });
  } finally {
    await f.cleanup();
  }
});

test.each(["agent", "coworker", "factory"])(
  "%s native goal recovery settles final usage and arms the same goal before one continuation",
  async (owner) => {
    const labels: Record<string, Record<string, string> | undefined> = {
      agent: undefined,
      coworker: { "openkals.coworker.run-id": "coworker-one" },
      factory: factoryLabels,
    };
    const f = await fixture({
      labels: labels[owner],
      owner: owner === "agent" ? undefined : { constraints: capturedGoal() },
      nativeGoal: {
        kind: "recorded",
        revision: "source-goal-1",
        goal: {
          sessionId: "source-thread",
          objective: "Finish the approved report",
          status: "usage_limited",
          tokenBudget: 1000,
          tokensUsed: 700,
          timeUsedSeconds: 12,
          createdAt: 100,
          updatedAt: 110,
        },
      },
      recoverNativeGoals: { finalTokens: 760 },
    });
    try {
      await f.start("Finish the approved report");
      if (owner === "factory") await f.failed.promise;
      const recovery =
        owner === "factory"
          ? f.runtime.recoverForOwner(
              { agentId: f.source.id, expectedMessageId: "original-request" },
              f.factoryAuthority,
            )
          : undefined;
      await f.entered.promise;
      f.catalog.release();
      f.owner.admission.release();
      if (recovery) expect(await recovery).toMatchObject({ kind: "healed" });
      await f.runtime.flush();
      expect(f.counts().targetStarts).toBe(1);
      expect(f.restoredGoals).toEqual([
        expect.objectContaining({
          plan: expect.objectContaining({
            objective: "Finish the approved report",
            tokenBudget: 1000,
            tokensUsed: 760,
            nativeTokenBudget: 240,
          }),
          factory: owner === "factory",
        }),
      ]);
      const scope =
        owner === "factory" ? "factory:factory-shared:station-maker" : `agent:${f.source.id}`;
      const ledger = await new FileQuotaRecoveryStore(path.join(f.root, "quota-recovery")).get(
        scope,
      );
      expect(ledger?.phase).toBe("healed");
      expect(ledger?.constraints?.tokens).toEqual({ kind: "recorded", limit: 1000, used: 760 });
      const journal = JSON.parse(
        await readFile(
          path.join(
            f.root,
            "quota-recovery",
            `goal-${createHash("sha256").update(scope).digest("hex")}.json`,
          ),
          "utf8",
        ),
      );
      expect(journal).toMatchObject({
        stopReceipt: { after: { goal: { tokensUsed: 760, status: "paused" } } },
        settledPlan: { tokenBudget: 1000, tokensUsed: 760, nativeTokenBudget: 240 },
      });
      expect(f.manager.getAgent(f.source.id)?.config.systemPrompt).toBe("Keep the approved role.");
      if (owner !== "agent")
        expect(ledger?.constraints?.goal).toMatchObject({
          id: "captured-run-goal",
          revision: "captured-user-intent",
        });
    } finally {
      await f.cleanup();
    }
  },
);

test("a cold record remains fenced while native goal setup is awaiting acknowledgement", async () => {
  const f = await fixture({
    nativeGoal: {
      kind: "recorded",
      revision: "source-goal-1",
      goal: {
        sessionId: "source-thread",
        objective: "Finish the approved report",
        status: "usage_limited",
        tokenBudget: 1000,
        tokensUsed: 700,
        timeUsedSeconds: 12,
        createdAt: 100,
        updatedAt: 110,
      },
    },
    recoverNativeGoals: { finalTokens: 760, holdRestore: true },
  });
  try {
    await f.start("Finish the approved report");
    await f.entered.promise;
    f.catalog.release();
    await f.goalRestoring.promise;
    const cold = await new AgentStorage(path.join(f.root, "agents"), createTestLogger()).get(
      f.source.id,
    );
    expect(cold?.persistence?.metadata?.runtimeSessionHandoffUnconfirmed).toBe(true);
    expect(f.counts().targetStarts).toBe(0);
    f.goalRestored.release();
    await f.runtime.flush();
    const acknowledged = await new AgentStorage(
      path.join(f.root, "agents"),
      createTestLogger(),
    ).get(f.source.id);
    expect(acknowledged?.persistence?.metadata?.runtimeSessionHandoffUnconfirmed).not.toBe(true);
    expect(f.counts().targetStarts).toBe(1);
  } finally {
    await f.cleanup();
  }
});

test("Stop during native goal setup prevents the continuation prompt", async () => {
  const f = await fixture({
    nativeGoal: {
      kind: "recorded",
      revision: "source-goal-1",
      goal: {
        sessionId: "source-thread",
        objective: "Finish the report",
        status: "usage_limited",
        tokenBudget: 1000,
        tokensUsed: 700,
        timeUsedSeconds: 12,
        createdAt: 100,
        updatedAt: 110,
      },
    },
    recoverNativeGoals: { finalTokens: 760, holdRestore: true },
  });
  try {
    await f.start("Finish the report");
    await f.entered.promise;
    f.catalog.release();
    await f.goalRestoring.promise;
    const stopping = f.cancel();
    f.goalRestored.release();
    await stopping;
    await f.runtime.flush();
    expect(f.counts().targetStarts).toBe(0);
    expect(f.restoredGoals).toEqual([]);
    expect(f.manager.hasInFlightRun(f.source.id)).toBe(false);
  } finally {
    await f.cleanup();
  }
});

test("a replacement that is also exhausted advances to the next eligible provider without losing the task", async () => {
  const f = await fixture({ targetFailure: "Usage limit reached" });
  try {
    await f.start("Preserve my task through multiple provider quota failures.");
    await f.entered.promise;
    f.catalog.release();
    await f.runtime.flush();
    expect(f.counts().targetStarts).toBe(1);
    expect(f.finalStarts()).toBe(1);
    expect(f.manager.getAgent(f.source.id)?.provider).toBe("opencode");
  } finally {
    await f.cleanup();
  }
});

test("Stop during catalog selection cancels recovery and releases logical capacity", async () => {
  const f = await fixture();
  try {
    await f.start("Continue the task");
    await f.entered.promise;
    expect(f.manager.hasInFlightRun(f.source.id)).toBe(true);
    expect((await f.cancel()).cancelled).toBe(true);
    f.catalog.release();
    await f.runtime.flush();
    expect(f.counts().targetStarts).toBe(0);
    expect(f.manager.hasInFlightRun(f.source.id)).toBe(false);
  } finally {
    await f.cleanup();
  }
});

test("a newer user request with the same startup quota error remains eligible for its own recovery", async () => {
  const f = await fixture();
  try {
    await f.start("Original task");
    await f.entered.promise;
    expect((await f.cancel()).cancelled).toBe(true);
    await f.start("New authorized task", "new-request");
    await f.manager.waitForAgentRunSettlement(f.source.id);
    f.catalog.release();
    await f.runtime.flush();
    expect(f.counts().targetStarts).toBe(1);
    expect(f.counts().context).toContain("New authorized task");
  } finally {
    await f.cleanup();
  }
});

test("a session budget stop never consults another model", async () => {
  const f = await fixture({ error: "User goal token budget reached; quota is still available" });
  try {
    await f.start("Bounded task");
    await f.failed.promise;
    await f.runtime.flush();
    expect(f.counts()).toEqual({ providerReads: 0, targetStarts: 0, context: "" });
  } finally {
    await f.cleanup();
  }
});

test("native goal ownership is explicit missing evidence instead of being silently reset", async () => {
  const f = await fixture();
  try {
    await f.start("/goal Finish the work within the original budget");
    await f.failed.promise;
    await f.runtime.flush();
    expect(f.counts().targetStarts).toBe(0);
    expect(f.counts().providerReads).toBe(0);
    const history = await f.manager.getTimelineRows(f.source.id);
    expect(
      history.some(
        (row) =>
          row.item.type === "assistant_message" &&
          row.item.text.includes("Native goal state and remaining budget: not recorded"),
      ),
    ).toBe(true);
  } finally {
    await f.cleanup();
  }
});

test("unknown sign-in is not treated as a logged-in replacement", async () => {
  const f = await fixture({ authStatus: "unknown" });
  try {
    await f.start("Continue safely");
    await f.entered.promise;
    f.catalog.release();
    await f.runtime.flush();
    expect(f.counts().targetStarts).toBe(0);
    expect(f.manager.getTimeline(f.source.id)).toContainEqual({
      type: "assistant_message",
      text: "[Healer] No eligible signed-in replacement model is confirmed. Your conversation and work are retained.",
      source: "system",
    });
  } finally {
    await f.cleanup();
  }
});

test("a model-specific access receipt permits continuation without inventing account-wide sign-in", async () => {
  const f = await fixture({ authStatus: "unknown", credentialedModelIds: ["gpt-6-luna"] });
  try {
    await f.start("Finish with a model whose configured access is confirmed.");
    await f.entered.promise;
    f.catalog.release();
    await f.runtime.flush();
    expect(f.counts().targetStarts).toBe(1);
    expect(f.manager.getAgent(f.source.id)?.config.model).toBe("gpt-6-luna");
  } finally {
    await f.cleanup();
  }
});

test("incompatible permissions explain the missing check without stopping the source", async () => {
  const f = await fixture({ targetAllowed: false });
  try {
    await f.start("Continue with existing restrictions");
    await f.entered.promise;
    f.catalog.release();
    await f.runtime.flush();
    expect(f.counts().targetStarts).toBe(0);
    expect(f.manager.getAgent(f.source.id)?.provider).toBe("claude");
    expect(f.manager.getTimeline(f.source.id)).toContainEqual({
      type: "assistant_message",
      text: "[Healer] Replacement permissions: not checked. Your conversation and work are retained.",
      source: "system",
    });
  } finally {
    await f.cleanup();
  }
});

test("shutdown during model selection cannot start a late replacement", async () => {
  const f = await fixture();
  try {
    await f.start("Continue the task");
    await f.entered.promise;
    f.runtime.dispose();
    f.catalog.release();
    await f.runtime.flush();
    expect(f.counts().targetStarts).toBe(0);
    expect(f.manager.hasInFlightRun(f.source.id)).toBe(false);
  } finally {
    await f.cleanup();
  }
});

test.each(["openkals.factory.id", "openkals.coworker.run-id"])(
  "%s ownership keeps model choice with its scheduler",
  async (label) => {
    const f = await fixture({ labels: { [label]: "owned-run" } });
    try {
      await f.start("Owned task");
      await f.failed.promise;
      await f.runtime.flush();
      expect(f.counts().providerReads).toBe(0);
      expect(f.counts().targetStarts).toBe(0);
    } finally {
      await f.cleanup();
    }
  },
);

test("a coworker recovers only after its owner durably admits the replacement", async () => {
  const f = await fixture({ labels: { "openkals.coworker.run-id": "coworker-one" }, owner: {} });
  try {
    await f.start("Finish the captured coworker checklist.");
    await f.entered.promise;
    f.catalog.release();
    await f.owner.entered.promise;
    expect(f.counts().targetStarts).toBe(0);
    f.owner.admission.release();
    await f.runtime.flush();
    expect(f.counts().targetStarts).toBe(1);
    expect(f.ownerCalls.find((call) => call.operation === "admit")).toMatchObject({
      ownerId: "coworker-one",
      sourceModel: "claude/claude-haiku-4-5",
      targetModel: "codex/gpt-6-luna",
      workspaceId: "original-project",
    });
    expect(f.ownerCalls.find((call) => call.operation === "settle")).toMatchObject({
      outcome: "healed",
    });
    expect(f.ownerCalls[0]).toMatchObject({ cwd: f.root });
    expect(f.counts().context).toContain("Finish the captured coworker checklist.");
  } finally {
    await f.cleanup();
  }
});

test("a coworker owner can withhold every otherwise eligible model", async () => {
  const f = await fixture({
    labels: { "openkals.coworker.run-id": "coworker-one" },
    owner: { allowedModels: [] },
  });
  try {
    await f.start("Retain the approved role and model constraints.");
    await f.entered.promise;
    f.catalog.release();
    await f.runtime.flush();
    expect(f.counts().targetStarts).toBe(0);
    expect(f.ownerCalls.some((call) => call.operation === "admit")).toBe(false);
  } finally {
    await f.cleanup();
  }
});

test("Stop while coworker admission is pending prevents native replacement startup", async () => {
  const f = await fixture({ labels: { "openkals.coworker.run-id": "coworker-one" }, owner: {} });
  try {
    await f.start("Stop must win over recovery.");
    await f.entered.promise;
    f.catalog.release();
    await f.owner.entered.promise;
    const stopping = f.cancel();
    f.owner.admission.release();
    await stopping;
    await f.runtime.flush();
    expect(f.counts().targetStarts).toBe(0);
    expect(f.manager.hasInFlightRun(f.source.id)).toBe(false);
  } finally {
    await f.cleanup();
  }
});

test("plugin reload revokes a coworker's recovery authority before creation", async () => {
  const f = await fixture({ labels: { "openkals.coworker.run-id": "coworker-one" }, owner: {} });
  try {
    await f.start("Retain the run if its owner disconnects.");
    await f.entered.promise;
    f.owner.reload();
    f.catalog.release();
    await f.runtime.flush();
    expect(f.counts().targetStarts).toBe(0);
    expect(f.ownerCalls.some((call) => call.operation === "admit")).toBe(false);
  } finally {
    await f.cleanup();
  }
});

test("a refused owner admission cannot start another model", async () => {
  const f = await fixture({
    labels: { "openkals.coworker.run-id": "coworker-one" },
    owner: { rejectAdmit: true },
  });
  try {
    f.owner.admission.release();
    await f.start("Do not bypass owner admission.");
    await f.entered.promise;
    f.catalog.release();
    await f.runtime.flush();
    expect(f.counts().targetStarts).toBe(0);
  } finally {
    await f.cleanup();
  }
});

test("a missing owner receipt is visible even when native startup succeeded", async () => {
  const f = await fixture({
    labels: { "openkals.coworker.run-id": "coworker-one" },
    owner: { rejectSettle: true },
  });
  try {
    f.owner.admission.release();
    await f.start("Retain evidence if the owner cannot record the acknowledgement.");
    await f.entered.promise;
    f.catalog.release();
    await f.runtime.flush();
    expect(f.counts().targetStarts).toBe(1);
    expect(
      f.manager
        .getTimeline(f.source.id)
        .some(
          (item) =>
            item.type === "assistant_message" &&
            item.text.includes("Run recovery acknowledgement: not recorded"),
        ),
    ).toBe(true);
  } finally {
    await f.cleanup();
  }
});

test("an unrecognized owner token cannot bypass AgentManager's run ownership guard", async () => {
  const f = await fixture({
    labels: { "openkals.coworker.run-id": "coworker-one" },
    owner: {},
    untrustedOwnerAuthority: true,
  });
  try {
    f.owner.admission.release();
    await f.start("Retain my coworker without an authentic owner lease.");
    await f.entered.promise;
    f.catalog.release();
    await f.runtime.flush();
    expect(f.counts().targetStarts).toBe(0);
    expect(f.ownerCalls.some((call) => call.operation === "admit")).toBe(false);
    expect(f.manager.getAgent(f.source.id)?.provider).toBe("claude");
  } finally {
    await f.cleanup();
  }
});

test("Stop after native acknowledgement cannot append a late continuing message", async () => {
  const f = await fixture({
    labels: { "openkals.coworker.run-id": "coworker-one" },
    owner: { holdSettle: true },
    holdReplacement: true,
  });
  try {
    f.owner.admission.release();
    await f.start("Stop after the replacement starts.");
    await f.entered.promise;
    f.catalog.release();
    await f.owner.settling.promise;
    expect(f.counts().targetStarts).toBe(1);
    expect((await f.cancel()).cancelled).toBe(true);
    f.owner.receipt.release();
    await f.runtime.flush();
    expect(
      f.manager
        .getTimeline(f.source.id)
        .some(
          (item) =>
            item.type === "assistant_message" && item.text.startsWith("[Healer] Continuing"),
        ),
    ).toBe(false);
  } finally {
    await f.cleanup();
  }
});

function capturedGoal(): RecoveryConstraints {
  return {
    goal: {
      kind: "recorded",
      id: "captured-run-goal",
      revision: "captured-user-intent",
      objective: "Finish the original report",
      status: "active",
    },
    tokens: { kind: "unbounded" },
    spendMicros: { kind: "unbounded" },
    attempts: { kind: "unbounded" },
    deadline: { kind: "unbounded" },
    pin: { kind: "preferred", binding: "claude/claude-haiku-4-5" },
    allowedModels: null,
    independentReview: { required: false, authorClass: null },
  };
}

test("the coworker goal owns the budget scope even when a human steers its conversation", async () => {
  const constraints = capturedGoal();
  const f = await fixture({
    labels: { "openkals.coworker.run-id": "run-one" },
    owner: { constraints },
  });
  try {
    f.catalog.release();
    f.owner.admission.release();
    await f.start("Latest steering for the retained report", "human-steering");
    await f.failed.promise;
    await f.runtime.flush();
    expect(f.counts().targetStarts).toBe(1);
    const record = await new FileQuotaRecoveryStore(path.join(f.root, "quota-recovery")).get(
      `agent:${f.source.id}`,
    );
    expect(record?.taskId).toBe(
      JSON.stringify(["goal", "captured-run-goal", "captured-user-intent"]),
    );
    expect(record?.constraints).toEqual(constraints);
  } finally {
    await f.cleanup();
  }
});

test("an exhausted captured coworker budget blocks before catalog access or native startup", async () => {
  const constraints = capturedGoal();
  constraints.tokens = { kind: "recorded", limit: 100, used: 100 };
  const f = await fixture({
    labels: { "openkals.coworker.run-id": "run-one" },
    owner: { constraints },
  });
  try {
    await f.start("Keep the original limit");
    await f.failed.promise;
    await f.runtime.flush();
    expect(f.counts().providerReads).toBe(0);
    expect(f.counts().targetStarts).toBe(0);
    expect(
      f.manager
        .getTimeline(f.source.id)
        .some(
          (item) => item.type === "assistant_message" && item.text.includes("original task budget"),
        ),
    ).toBe(true);
  } finally {
    await f.cleanup();
  }
});

test("a native goal observed outside slash history cannot silently become an ordinary unbounded task", async () => {
  const f = await fixture({
    nativeGoal: {
      kind: "recorded",
      goal: {
        sessionId: "native-thread",
        objective: "Original native goal",
        status: "usage_limited",
        tokenBudget: 100,
        tokensUsed: 70,
        timeUsedSeconds: 12,
        createdAt: 1000,
        updatedAt: 2000,
      },
    },
  });
  try {
    await f.start("A plain human message without a goal slash command");
    await f.failed.promise;
    await f.runtime.flush();
    expect(f.counts().providerReads).toBe(0);
    expect(f.counts().targetStarts).toBe(0);
    expect(
      f.manager
        .getTimeline(f.source.id)
        .some(
          (item) =>
            item.type === "assistant_message" && item.text.includes("70 of 100 tokens used"),
        ),
    ).toBe(true);
  } finally {
    await f.cleanup();
  }
});

test("Claude goal evidence without portable counters is retained and withholds a replacement", async () => {
  const f = await fixture({
    nativeGoal: {
      kind: "not_recorded",
      revision: "goal-one",
      evidence: {
        provider: "claude",
        state: "present",
        objective: "A model-created native goal",
        tokensAtStart: 42,
      },
    },
  });
  try {
    await f.start("A plain request without a goal slash command");
    await f.failed.promise;
    await f.runtime.flush();
    expect(f.counts().providerReads).toBe(0);
    expect(f.counts().targetStarts).toBe(0);
    expect(
      f.manager
        .getTimeline(f.source.id)
        .some(
          (item) =>
            item.type === "assistant_message" &&
            item.text.includes("Native goal evidence is retained"),
        ),
    ).toBe(true);
  } finally {
    await f.cleanup();
  }
});

test("a newer native goal during catalog lookup cancels an earlier no-goal admission", async () => {
  const observed: AgentRecoveryGoalObservation = { kind: "none", revision: "no-goal" };
  const f = await fixture({ nativeGoal: observed });
  try {
    await f.start("Keep the original task");
    await f.entered.promise;
    observed.revision = "new-native-goal";
    f.catalog.release();
    await f.runtime.flush();
    expect(f.counts().targetStarts).toBe(0);
  } finally {
    await f.cleanup();
  }
});

const factoryLabels = {
  "openkals.factory.id": "factory-shared",
  "openkals.factory.station": "station-maker",
  "openkals.factory.generation": "1",
  "openkals.recovery.scope": "factory",
  "openkals.recovery.owner-id": "factory-shared/station-maker",
  "openkals.recovery.plugin-id": "software-factory",
};

test.each(["agent", "coworker", "factory"])(
  "%s retains its task when another run exhausts all targets during discovery",
  async (scope) => {
    const options: FixtureOptions = {};
    if (scope === "coworker") {
      options.labels = { "openkals.coworker.run-id": "coworker-one" };
      options.owner = {};
    }
    if (scope === "factory") {
      options.labels = factoryLabels;
      options.owner = {};
    }
    const f = await fixture(options);
    try {
      await f.start("Retain the approved task and role while no target is available.");
      let recovering: Promise<unknown> = Promise.resolve();
      if (scope === "factory") {
        await f.failed.promise;
        recovering = f.runtime.recoverForOwner(
          { agentId: f.source.id, expectedMessageId: "original-request" },
          f.factoryAuthority,
        );
      }
      await f.entered.promise;
      const store = new FileQuotaRecoveryStore(path.join(f.root, "quota-recovery"));
      await store.block({ provider: "codex", model: "gpt-6-luna" }, false, Date.now() + 60_000);
      await store.block({ provider: "opencode", model: "muse" }, false, Date.now() + 60_000);
      f.catalog.release();
      f.owner.admission.release();
      await recovering;
      await f.runtime.flush();
      expect(f.counts().targetStarts).toBe(0);
      expect(f.finalStarts()).toBe(0);
      expect(f.manager.getAgent(f.source.id)).toMatchObject({
        provider: "claude",
        cwd: f.root,
        workspaceId: "original-project",
        config: { systemPrompt: "Keep the approved role." },
      });
      expect(f.manager.hasInFlightRun(f.source.id)).toBe(false);
      const text = f.manager
        .getTimeline(f.source.id)
        .filter((item) => item.type === "assistant_message")
        .map((item) => item.text)
        .join("\n");
      expect(text).toContain("No eligible signed-in replacement model is confirmed.");
    } finally {
      await f.cleanup();
    }
  },
);

test.each([
  { kind: "healed", agentId: "agent", binding: "claude/haiku", messageId: "continued" },
  { kind: "blocked", reason: "pin_required", message: "The required model is unavailable." },
])("recovery $kind replies retain old shapes and optional recorded quota scope", (legacy) => {
  expect(AgentOwnerRecoverQuotaResultSchema.parse(legacy)).toEqual(legacy);
  const scoped = {
    ...legacy,
    sourceQuota: { binding: "codex/gpt-5.4-mini", scope: "model" },
  };
  expect(AgentOwnerRecoverQuotaResultSchema.parse(scoped)).toEqual(scoped);
});

test("Factory receives the trusted model quota scope with its acknowledged continuation", async () => {
  const f = await fixture({
    labels: factoryLabels,
    owner: {},
    failureCode: "model_usage_limit_exceeded",
  });
  try {
    await f.start("Continue this station with another eligible model");
    await f.failed.promise;
    f.catalog.release();
    f.owner.admission.release();
    const result = await f.runtime.recoverForOwner(
      { agentId: f.source.id, expectedMessageId: "original-request" },
      f.factoryAuthority,
    );
    expect(result).toMatchObject({
      kind: "healed",
      agentId: f.source.id,
      binding: "codex/gpt-6-luna",
      sourceQuota: { binding: "claude/claude-haiku-4-5", scope: "model" },
    });
    expect(f.counts().targetStarts).toBe(1);
  } finally {
    await f.cleanup();
  }
});

test("a legacy owner without source preparation cannot release a managed goal", async () => {
  const f = await fixture({ labels: factoryLabels, owner: {} });
  try {
    await f.start("Keep the native journal fenced until its owner supports recovery");
    await f.failed.promise;
    // Exercise the coordinator's capability gate independently of native admission.
    f.source.config.providerOptions = { factorySessionGoal: { goalId: "owned-native-goal" } };
    f.catalog.release();
    f.owner.admission.release();
    const result = await f.runtime.recoverForOwner(
      { agentId: f.source.id, expectedMessageId: "original-request" },
      f.factoryAuthority,
    );
    expect(result).toMatchObject({ kind: "blocked", reason: "owner_not_checked" });
    expect(f.counts().targetStarts).toBe(0);
    expect(f.ownerCalls.some((call) => call.operation === "admit")).toBe(false);
  } finally {
    await f.cleanup();
  }
});

test("Factory cannot adopt a started successor whose owner settlement was not recorded", async () => {
  const f = await fixture({ labels: factoryLabels, owner: { rejectSettle: true } });
  try {
    await f.start("Do not adopt a successor without its owner receipt");
    await f.failed.promise;
    f.catalog.release();
    f.owner.admission.release();
    const result = await f.runtime.recoverForOwner(
      { agentId: f.source.id, expectedMessageId: "original-request" },
      f.factoryAuthority,
    );
    expect(result).toMatchObject({ kind: "blocked", reason: "continuation_unconfirmed" });
    expect(f.counts().targetStarts).toBe(1);
    expect(
      f.manager
        .getTimeline(f.source.id)
        .some(
          (item) =>
            item.type === "assistant_message" &&
            item.text.includes("Run recovery acknowledgement: not recorded"),
        ),
    ).toBe(true);
  } finally {
    await f.cleanup();
  }
});

test("Factory yields a trusted terminal quota to the shared coordinator and adopts one acknowledged replacement", async () => {
  const f = await fixture({ labels: factoryLabels, owner: {} });
  try {
    await f.start("Complete the same station and keep the partial files");
    await f.failed.promise;
    await f.runtime.flush();
    expect(f.counts().providerReads).toBe(0);
    const recovering = f.runtime.recoverForOwner(
      { agentId: f.source.id, expectedMessageId: "original-request" },
      f.factoryAuthority,
    );
    await f.entered.promise;
    const duplicate = f.runtime.recoverForOwner(
      { agentId: f.source.id, expectedMessageId: "original-request" },
      f.factoryAuthority,
    );
    f.catalog.release();
    f.owner.admission.release();
    const result = await recovering;
    expect(result).toMatchObject({
      kind: "healed",
      agentId: f.source.id,
      binding: "codex/gpt-6-luna",
      sourceQuota: { binding: "claude/claude-haiku-4-5", scope: "provider" },
    });
    expect(await duplicate).toEqual(result);
    expect(f.counts().targetStarts).toBe(1);
    expect(f.manager.getAgent(f.source.id)?.labels).toMatchObject({
      "openkals.factory.generation": "2",
      "openkals.recovery.owner-id": "factory-shared/station-maker",
    });
  } finally {
    await f.cleanup();
  }
});

test.each(["user Stop", "owner Stop"])(
  "Factory %s after startup cannot return an adoptable continuation",
  async (stop) => {
    const f = await fixture({
      labels: factoryLabels,
      owner: { holdSettle: true },
      holdReplacement: true,
    });
    try {
      await f.start("Stop while the owner records replacement startup");
      await f.failed.promise;
      const recovering = f.runtime.recoverForOwner(
        { agentId: f.source.id, expectedMessageId: "original-request" },
        f.factoryAuthority,
      );
      f.catalog.release();
      f.owner.admission.release();
      await f.owner.settling.promise;
      expect(f.counts().targetStarts).toBe(1);
      if (stop === "user Stop") await f.cancel();
      else f.owner.stopped = true;
      f.owner.receipt.release();
      expect(await recovering).toMatchObject({ kind: "blocked" });
      expect(
        f.manager
          .getTimeline(f.source.id)
          .some(
            (item) =>
              item.type === "assistant_message" && item.text.startsWith("[Healer] Continuing"),
          ),
      ).toBe(false);
    } finally {
      await f.cleanup();
    }
  },
);

test("a UI authority or quoted quota text cannot dispatch a Factory replacement", async () => {
  const f = await fixture({
    labels: factoryLabels,
    error: "Task context window exceeded",
    owner: {},
  });
  try {
    await f.start("The quoted text says Usage limit reached");
    await f.failed.promise;
    expect(
      await f.runtime.recoverForOwner(
        { agentId: f.source.id, expectedMessageId: "original-request" },
        {},
      ),
    ).toMatchObject({ kind: "blocked", reason: "owner_not_checked" });
    expect(
      await f.runtime.recoverForOwner(
        { agentId: f.source.id, expectedMessageId: "original-request" },
        f.factoryAuthority,
      ),
    ).toMatchObject({ kind: "blocked", reason: "owner_not_checked" });
    expect(f.counts().providerReads).toBe(0);
    expect(f.counts().targetStarts).toBe(0);
  } finally {
    await f.cleanup();
  }
});

function factoryEnforcements(): RecoveryTargetEnforcement[] {
  return [
    {
      binding: "codex/gpt-6-luna",
      independenceClass: "openai",
      goal: true,
      attempts: true,
      deadline: true,
      tokens: false,
      spendMicros: false,
    },
  ];
}

test("Factory deadline and cumulative attempts are retained in the shared file ledger", async () => {
  const constraints = capturedGoal();
  constraints.attempts = { kind: "recorded", limit: 10, used: 1 };
  constraints.deadline = { kind: "recorded", at: Date.now() + 60_000 };
  const f = await fixture({
    labels: factoryLabels,
    owner: { constraints, enforcements: factoryEnforcements() },
  });
  try {
    await f.start("Keep the captured Factory goal");
    await f.failed.promise;
    const result = f.runtime.recoverForOwner(
      { agentId: f.source.id, expectedMessageId: "original-request" },
      f.factoryAuthority,
    );
    f.catalog.release();
    f.owner.admission.release();
    expect(await result).toMatchObject({ kind: "healed" });
    const saved = await new FileQuotaRecoveryStore(path.join(f.root, "quota-recovery")).get(
      "factory:factory-shared:station-maker",
    );
    expect(saved).toMatchObject({
      phase: "healed",
      constraints: {
        attempts: { kind: "recorded", limit: 10, used: 2 },
        deadline: constraints.deadline,
        goal: constraints.goal,
      },
    });
    expect(f.manager.getAgent(f.source.id)?.labels["openkals.factory.class"]).toBe("openai");
  } finally {
    await f.cleanup();
  }
});

test("Factory Stop during native creation is rechecked through the live owner before prompt delivery", async () => {
  const f = await fixture({ labels: factoryLabels, owner: {}, holdTargetCreate: true });
  try {
    await f.start("Retain the same task");
    await f.failed.promise;
    const recovering = f.runtime.recoverForOwner(
      { agentId: f.source.id, expectedMessageId: "original-request" },
      f.factoryAuthority,
    );
    f.catalog.release();
    f.owner.admission.release();
    await f.targetCreating.promise;
    f.owner.stopped = true;
    f.targetCreation.release();
    expect(await recovering).toMatchObject({ kind: "blocked" });
    expect(f.counts().targetStarts).toBe(0);
    expect(f.manager.listAgents()).toEqual([]);
  } finally {
    await f.cleanup();
  }
});

test("a healing notice cannot replace the completed station's machine result", async () => {
  const f = await fixture({ labels: factoryLabels, owner: {} });
  try {
    await f.start("Return schema-valid JSON");
    await f.failed.promise;
    const recovering = f.runtime.recoverForOwner(
      { agentId: f.source.id, expectedMessageId: "original-request" },
      f.factoryAuthority,
    );
    f.catalog.release();
    f.owner.admission.release();
    expect(await recovering).toMatchObject({ kind: "healed" });
    await f.manager.waitForAgentEvent(f.source.id, { signal: AbortSignal.timeout(2000) });
    await f.runtime.flush();
    expect(await f.manager.getLastAssistantMessage(f.source.id)).toBe('{"ok":true}');
  } finally {
    await f.cleanup();
  }
});

test("an original Factory deadline that expires during native creation blocks prompt delivery", async () => {
  let now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const constraints = capturedGoal();
  constraints.deadline = { kind: "recorded", at: now + 60_000 };
  const f = await fixture({
    labels: factoryLabels,
    owner: { constraints, enforcements: factoryEnforcements() },
    holdTargetCreate: true,
  });
  try {
    await f.start("Keep the original deadline");
    await f.failed.promise;
    const result = f.runtime.recoverForOwner(
      { agentId: f.source.id, expectedMessageId: "original-request" },
      f.factoryAuthority,
    );
    f.catalog.release();
    f.owner.admission.release();
    await f.targetCreating.promise;
    now += 60_001;
    f.targetCreation.release();
    expect(await result).toMatchObject({ kind: "blocked", reason: "budget_exhausted" });
    expect(f.counts().targetStarts).toBe(0);
  } finally {
    await f.cleanup();
    vi.restoreAllMocks();
  }
});

test.each([false, true])(
  "native integration isolation is checked before source shutdown: target support %s",
  async (supported) => {
    const f = await fixture({
      nativeIntegrationPolicy: "explicit-only",
      integrationPolicySupported: supported,
    });
    try {
      await f.start("Keep the same restricted integrations");
      await f.entered.promise;
      f.catalog.release();
      await f.runtime.flush();
      expect(f.counts().targetStarts).toBe(supported ? 1 : 0);
      expect(f.manager.getAgent(f.source.id)?.provider).toBe(supported ? "codex" : "claude");
      if (supported) {
        const cold = new AgentStorage(path.join(f.root, "agents"), createTestLogger());
        const [record] = await cold.list();
        expect(record.config?.nativeIntegrationPolicy).toBe("explicit-only");
      }
    } finally {
      await f.cleanup();
    }
  },
);
