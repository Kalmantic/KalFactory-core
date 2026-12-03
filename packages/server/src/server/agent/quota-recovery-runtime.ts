import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import type { Logger } from "pino";
import {
  recoveryConstraintMessages,
  type RecoveryTargetEnforcement,
  type RecoveryConstraints,
} from "@openkals/plugin/server";
import type { AgentOwnerRecoverQuotaResult } from "@openkals/protocol/messages";
import type {
  FactoryWorkAuthority,
  FactoryWorkAuthorityVerifier,
} from "./factory-work-authority.js";
import { withTimeout } from "../../utils/promise-timeout.js";
import {
  planNativeGoalRecovery,
  settleNativeGoalRecovery,
  type NativeGoalRecoveryPlan,
  type NativeGoalRecoverySupport,
} from "./native-goal-recovery.js";
import { writeJsonFileAtomic } from "../atomic-file.js";
import type {
  AgentManager,
  AgentManagerEvent,
  AgentSessionHandoffInput,
  ManagedAgent,
  FactorySourceRecoveryBridge,
} from "./agent-manager.js";
import type {
  AgentStreamEvent,
  ProviderSnapshotEntry,
  AgentRecoveryGoalObservation,
} from "./agent-sdk-types.js";
import { buildQuotaRecoveryContext, nativeGoalRequestId } from "./quota-recovery-context.js";
import type { AgentTimelineRow } from "./agent-timeline-store-types.js";
import {
  hasRecoveryModelAccess,
  planQuotaRecovery,
  type RecoveryBinding,
} from "./quota-recovery-policy.js";
import {
  FileQuotaRecoveryStore,
  QuotaRecovery,
  type QuotaRecoveryResult,
  type QuotaRecoveryWork,
} from "./quota-recovery.js";
import type { QuotaRecoveryOwner, QuotaRecoveryOwners } from "./quota-recovery-owner.js";

export interface QuotaRecoveryRuntimeOptions {
  manager: AgentManager;
  home: string;
  logger: Logger;
  owners?: QuotaRecoveryOwners;
  factoryAuthorities?: FactoryWorkAuthorityVerifier;
  providers(cwd: string): Promise<ProviderSnapshotEntry[]>;
  target(input: {
    source: ManagedAgent;
    binding: RecoveryBinding;
    entry: ProviderSnapshotEntry;
    outputSchema?: unknown;
  }): AgentSessionHandoffInput["target"] | null;
}

interface PendingRecovery {
  source: ManagedAgent;
  reservation: object;
  work: QuotaRecoveryWork;
  context: string;
  outputSchema?: unknown;
  canceled: boolean;
  targets: Map<string, AgentSessionHandoffInput["target"]>;
  owner: QuotaRecoveryOwner | null;
  ownerModels: string[] | null;
  detail?: string;
  ownerReceiptMissing?: boolean;
  nativeGoalRevision?: string;
  nativeObservation?: AgentRecoveryGoalObservation;
  nativePlan?: NativeGoalRecoveryPlan;
  goalSupport?: Map<string, NativeGoalRecoverySupport>;
  ownerNativeGoal?: { objective: string };
  ownerSourcePreparation?: boolean;
  factory?: boolean;
  sourceMessageId?: string;
  continuationMessageId?: string;
  ownerEnforcements?: RecoveryTargetEnforcement[];
  completion?: Promise<QuotaRecoveryResult>;
}
interface FactoryFailure {
  session: WeakRef<NonNullable<ManagedAgent["session"]>>;
  event: Extract<AgentStreamEvent, { type: "turn_failed" }>;
  messageId?: string;
}

/** Host-owned background observation. Reading or viewing a chat never initiates this work. */
export class QuotaRecoveryRuntime {
  private readonly pending = new Map<string, PendingRecovery>();
  private readonly tasks = new Set<Promise<QuotaRecoveryResult>>();
  private readonly factoryFailures = new Map<string, FactoryFailure>();
  private readonly healer: QuotaRecovery;
  private readonly unsubscribe: () => void;
  private readonly owners: QuotaRecoveryOwners;
  private disposed = false;

  constructor(private readonly options: QuotaRecoveryRuntimeOptions) {
    this.owners = options.owners ?? { acquire: () => null };
    this.healer = new QuotaRecovery(
      new FileQuotaRecoveryStore(path.join(options.home, "quota-recovery")),
      {
        inspect: async (scope) => this.inspect(scope),
        providers: async (cwd) => {
          const catalog = await options.providers(cwd);
          await this.prepareTargets(cwd, catalog);
          return catalog;
        },
        replace: async (input) => {
          const pending = this.pending.get(input.work.scopeKey);
          const source =
            pending &&
            options.manager.getReservedQuotaSource(pending.source.id, pending.reservation);
          const target = pending?.targets.get(`${input.binding.provider}/${input.binding.model}`);
          if (!pending || !source?.session || !target || pending.canceled || this.disposed)
            return { kind: "changed" };
          return options.manager.handoffAgentSession({
            agentId: source.id,
            expectedSession: source.session,
            expectedUpdatedAt: source.updatedAt.getTime(),
            target,
            context: pending.context,
            recoveryIdentity: {
              scopeKey: pending.work.scopeKey,
              taskId: pending.work.taskId,
              failureId: pending.work.failureId,
              sourceBinding: `${pending.work.current.provider}/${pending.work.current.model}`,
              ...(pending.sourceMessageId ? { sourceRequestId: pending.sourceMessageId } : {}),
            },
            outputSchema: pending.outputSchema,
            openkalsTools: source.config.openkalsTools ?? "all",
            reservation: pending.reservation,
            signal: input.signal,
            runOwner: pending.owner?.authorization,
            recoveryGoal: () => pending.nativePlan,
            recoveryGoalObservation: pending.nativeObservation,
            factorySourceRecovery: this.factorySourceBridge(pending, input.binding),
            sourceStopped: pending.nativePlan
              ? async (handle) => {
                  const settled = settleNativeGoalRecovery(
                    pending.nativeObservation!,
                    pending.nativePlan!,
                    handle?.metadata?.recoveryGoalStopReceipt,
                  );
                  pending.nativeGoalRevision = source.session?.getRecoveryGoalRevision?.();
                  if (settled.kind === "blocked") {
                    pending.work.blocked = settled.reason;
                    pending.detail = recoveryConstraintMessages[settled.reason];
                  } else {
                    pending.nativePlan = settled.plan;
                    this.applyNativeGoalConstraints(pending);
                    try {
                      await this.writeNativeGoalEvidence(pending, {
                        observation: pending.nativeObservation,
                        stopReceipt: handle?.metadata?.recoveryGoalStopReceipt,
                        settledPlan: settled.plan,
                      });
                    } catch {
                      pending.work.blocked = "goal_not_recorded";
                      pending.detail =
                        "Final native goal usage could not be recorded. No replacement was started.";
                    }
                  }
                }
              : undefined,
            deadlineAt:
              input.work.constraints?.deadline.kind === "recorded"
                ? input.work.constraints.deadline.at
                : undefined,
            verifyOwner: pending.factory
              ? () => this.verifyFactoryOwner(pending, input.binding)
              : undefined,
            recoveryLabels: pending.factory
              ? {
                  "openkals.factory.generation": String(
                    Number(source.labels["openkals.factory.generation"]) + 1,
                  ),
                  "openkals.factory.class":
                    pending.ownerEnforcements?.find(
                      (entry) =>
                        entry.binding === `${input.binding.provider}/${input.binding.model}`,
                    )?.independenceClass ?? "unknown",
                }
              : undefined,
            admit: async () => {
              const grant = await input.admit();
              if (
                !grant ||
                (pending.owner && !(await pending.owner.admit(input.binding, grant.requestId)))
              )
                return null;
              pending.continuationMessageId = grant.requestId;
              return grant;
            },
          });
        },
      },
    );
    this.unsubscribe = options.manager.subscribe((event) => this.observe(event), {
      replayState: false,
    });
  }

  dispose(): void {
    this.disposed = true;
    this.unsubscribe();
    this.factoryFailures.clear();
    for (const pending of this.pending.values()) {
      pending.canceled = true;
      this.options.manager.cancelQuotaRecovery(pending.source.id, pending.reservation);
      pending.owner?.release();
    }
  }

  private factorySourceBridge(
    pending: PendingRecovery,
    binding: RecoveryBinding,
  ): FactorySourceRecoveryBridge | undefined {
    const owner = pending.owner,
      observation = pending.nativeObservation;
    if (
      !pending.ownerSourcePreparation ||
      observation?.kind !== "recorded" ||
      !observation.revision ||
      !owner?.prepareSource ||
      !owner.sourcePaused
    )
      return undefined;
    const revision = observation.revision;
    return {
      prepare: () => owner.prepareSource!(binding, revision),
      paused: async (state) => {
        if (!(await owner.sourcePaused!(state)))
          throw new Error("Factory source pause journal acknowledgement was not recorded");
      },
    };
  }

  private async verifyFactoryOwner(
    pending: PendingRecovery,
    binding: RecoveryBinding,
  ): Promise<boolean> {
    if (pending.continuationMessageId)
      return Boolean(await pending.owner?.verify?.(binding, pending.continuationMessageId));
    if (!pending.ownerSourcePreparation || !pending.owner) return false;
    const reply = await pending.owner.inspect();
    return (
      reply.kind === "ready" &&
      reply.sourcePreparationV1 === true &&
      (reply.allowedModels === null ||
        reply.allowedModels.includes(`${binding.provider}/${binding.model}`))
    );
  }

  async flush(): Promise<void> {
    while (this.tasks.size > 0) await Promise.allSettled(this.tasks);
  }

  /** The executor yields its scheduling lane; only its authenticated plugin socket may call this. */
  async recoverForOwner(
    input: { agentId: string; expectedMessageId: string },
    authority: FactoryWorkAuthority,
  ): Promise<AgentOwnerRecoverQuotaResult> {
    const source = this.options.manager.getAgent(input.agentId);
    const denied = (): AgentOwnerRecoverQuotaResult => ({
      kind: "blocked",
      reason: "owner_not_checked",
      message:
        "The current station failure and live owner were not checked. The run and partial work are preserved.",
    });
    if (!source || !this.factoryCallerMatches(source, authority)) return denied();
    const active = [...this.pending.values()].find(
      (p) =>
        p.factory && p.source.id === input.agentId && p.sourceMessageId === input.expectedMessageId,
    );
    const cached = this.factoryFailures.get(input.agentId);
    if (!active && !this.factoryRequestIsCurrent(source, cached, input.expectedMessageId))
      return denied();
    const pending = active ?? this.beginRecovery(source, cached!.event, true);
    if (!pending?.completion) return denied();
    const result = await pending.completion;
    const sourceQuota = {
      binding: `${pending.work.current.provider}/${pending.work.current.model}`,
      scope: pending.work.quotaScope ?? ("provider" as const),
    };
    if (result.kind === "healed" && pending.continuationMessageId)
      return {
        kind: "healed",
        agentId: result.agentId,
        binding: `${result.binding.provider}/${result.binding.model}`,
        messageId: pending.continuationMessageId,
        sourceQuota,
      };
    const reason = result.kind === "blocked" ? result.reason : "state_changed";
    return {
      kind: "blocked",
      reason,
      sourceQuota,
      message:
        pending.detail ??
        recoveryConstraintMessages[reason as keyof typeof recoveryConstraintMessages] ??
        `Factory recovery ${reason}. The run and partial work are preserved.`,
    };
  }

  private factoryCallerMatches(source: ManagedAgent, authority: FactoryWorkAuthority): boolean {
    const pluginId = source.labels["openkals.recovery.plugin-id"];
    const owner = this.options.factoryAuthorities?.owner(authority);
    const allowed =
      !this.disposed &&
      Boolean(source.session && pluginId) &&
      source.labels["openkals.recovery.scope"] === "factory" &&
      owner === `plugin:${pluginId}`;
    if (!allowed)
      this.options.logger.debug(
        { agentId: source.id, pluginId, owner, scope: source.labels["openkals.recovery.scope"] },
        "Factory recovery caller changed",
      );
    return allowed;
  }

  private factoryRequestIsCurrent(
    source: ManagedAgent,
    cached: FactoryFailure | undefined,
    expected: string,
  ): boolean {
    const latest = this.latestRequestId(source.id);
    const allowed = Boolean(
      cached &&
      cached.session.deref() === source.session &&
      cached.messageId === expected &&
      latest === expected &&
      this.currentFailure(source, cached.event, true),
    );
    if (!allowed)
      this.options.logger.debug(
        {
          agentId: source.id,
          cached: Boolean(cached),
          sessionMatches: cached?.session.deref() === source.session,
          expected,
          observed: cached?.messageId,
          latest,
          lifecycle: source.lifecycle,
        },
        "Factory recovery source changed",
      );
    return allowed;
  }

  private observe(event: AgentManagerEvent): void {
    if (this.disposed || event.type !== "agent_stream") return;
    if (event.event.type === "turn_canceled") this.observeCancellation(event.agentId, event.event);
    if (event.event.type === "turn_failed") this.observeFailure(event.agentId, event.event);
  }

  private observeCancellation(
    agentId: string,
    event: Extract<AgentStreamEvent, { type: "turn_canceled" }>,
  ): void {
    const pending = [...this.pending.values()].find((entry) => entry.source.id === agentId);
    const settled = this.options.manager.getAgent(agentId)?.lastSettledTurn;
    if (
      pending &&
      settled?.outcome === "canceled" &&
      (!event.turnId || event.turnId === settled.turnId)
    )
      pending.canceled = true;
  }

  private observeFailure(
    agentId: string,
    event: Extract<AgentStreamEvent, { type: "turn_failed" }>,
  ): void {
    const source = this.options.manager.getAgent(agentId);
    if (source?.session && this.ownedRun(source)) {
      if (this.currentFailure(source, event, true))
        this.factoryFailures.set(agentId, {
          session: new WeakRef(source.session),
          event,
          messageId: this.latestRequestId(agentId),
        });
      if (this.factoryFailures.size > 1024)
        this.factoryFailures.delete(this.factoryFailures.keys().next().value!);
      return;
    }
    if (!source?.session || !this.currentFailure(source, event)) return;
    this.beginRecovery(source, event, false);
  }

  private beginRecovery(
    source: ManagedAgent,
    event: Extract<AgentStreamEvent, { type: "turn_failed" }>,
    factory: boolean,
  ): PendingRecovery | null {
    const current = {
      provider: source.provider,
      model: source.runtimeInfo?.model ?? source.config.model ?? "",
    };
    const failure = { error: event.error, code: event.code };
    if (
      !current.model ||
      planQuotaRecovery({ current, failure, providers: [] }).kind === "not_quota"
    )
      return null;
    const failureId = createHash("sha256")
      .update(
        JSON.stringify([
          source.persistence?.sessionId,
          event.turnId,
          this.latestRequestId(source.id),
          failure,
        ]),
      )
      .digest("hex");
    const scopeKey = factory
      ? `factory:${source.labels["openkals.factory.id"]}:${source.labels["openkals.factory.station"]}`
      : `agent:${source.id}`;
    const existing = this.pending.get(scopeKey);
    if (existing?.work.failureId === failureId) return existing;
    const reservation = this.options.manager.reserveQuotaRecovery(source.id, () => {
      const pending = this.pending.get(scopeKey);
      if (pending?.reservation === reservation) pending.canceled = true;
    });
    if (!reservation) return null;
    const pending: PendingRecovery = {
      source,
      reservation,
      context: "",
      canceled: false,
      targets: new Map(),
      owner: this.owners.acquire(source, failureId, this.latestRequestId(source.id)),
      ownerModels: null,
      factory,
      sourceMessageId: this.latestRequestId(source.id),
      work: {
        scopeKey,
        agentId: source.id,
        cwd: source.cwd,
        revision: randomUUID(),
        taskId: "not-recorded",
        failureId,
        current,
        failure,
        quotaScope:
          failure.code?.replace(/[_\s-]/g, "").toLowerCase() === "modelusagelimitexceeded"
            ? "model"
            : "provider",
      },
    };
    if ((factory || source.labels["openkals.coworker.run-id"]) && !pending.owner)
      pending.work.blocked = "owner_not_checked";
    if (factory && !this.factoryGenerationIsRecorded(source))
      pending.work.blocked = "context_not_recorded";
    this.pending.set(scopeKey, pending);
    const task = this.run(pending)
      .catch((error) => {
        this.options.logger.warn(
          { err: error, agentId: source.id },
          "Quota recovery observation failed",
        );
        return { kind: "blocked" as const, reason: "continuation_unconfirmed" as const };
      })
      .finally(() => {
        pending.owner?.release();
        this.options.manager.releaseQuotaRecovery(source.id, reservation);
        if (this.pending.get(scopeKey) === pending) this.pending.delete(scopeKey);
      });
    this.tasks.add(task);
    void task.finally(() => this.tasks.delete(task));
    pending.completion = task;
    return pending;
  }

  private factoryGenerationIsRecorded(source: ManagedAgent): boolean {
    const label = source.labels["openkals.factory.generation"] ?? "";
    const generation = Number(label);
    return (
      /^\d+$/.test(label) &&
      Number.isSafeInteger(generation) &&
      generation < Number.MAX_SAFE_INTEGER
    );
  }

  private latestRequestId(agentId: string): string | undefined {
    const request = this.options.manager
      .getTimeline(agentId)
      .findLast((item) => item.type === "user_message");
    return request?.type === "user_message"
      ? (request.clientMessageId ?? request.messageId)
      : undefined;
  }

  private ownedRun(source: ManagedAgent): boolean {
    // Registering an owner alone cannot opt Factory into background dispatch:
    // its executor must yield the station's scheduling lane to this coordinator.
    return Boolean(
      Object.keys(source.labels).some(
        (key) => key.startsWith("openkals.factory.") || key.startsWith("factory."),
      ) ||
      source.config.providerOptions?.factorySessionGoal ||
      (source.config.providerOptions?.factoryManagedGoalContext &&
        !source.labels["openkals.coworker.run-id"]),
    );
  }

  private currentFailure(
    source: ManagedAgent,
    failure: Extract<AgentStreamEvent, { type: "turn_failed" }>,
    allowFactory = false,
  ): boolean {
    if (source.internal || source.owner || (!allowFactory && this.ownedRun(source))) return false;
    if (source.lastError !== failure.error || source.lifecycle !== "error") return false;
    return (
      !failure.turnId ||
      (source.lastSettledTurn?.turnId === failure.turnId &&
        source.lastSettledTurn.outcome === "failed")
    );
  }

  private async inspect(scope: string): Promise<QuotaRecoveryWork | null> {
    const pending = this.pending.get(scope);
    if (!pending) return null;
    if (pending.canceled || this.disposed) return { ...pending.work, blocked: "canceled" };
    const source = this.options.manager.getReservedQuotaSource(
      pending.source.id,
      pending.reservation,
    );
    if (!source || (!pending.factory && this.ownedRun(source))) return null;
    if (
      pending.nativeGoalRevision !== undefined &&
      source.session?.getRecoveryGoalRevision?.() !== pending.nativeGoalRevision
    ) {
      pending.canceled = true;
      return { ...pending.work, blocked: "canceled" };
    }
    if (pending.owner) {
      try {
        const readiness = await pending.owner.inspect();
        if (readiness.kind === "blocked") {
          pending.work.blocked = readiness.reason;
          pending.detail = readiness.message;
        } else {
          if (readiness.constraints) pending.work.constraints = readiness.constraints;
          pending.ownerModels = readiness.allowedModels;
          pending.ownerEnforcements = readiness.enforcements;
          pending.ownerNativeGoal = readiness.nativeGoal;
          pending.ownerSourcePreparation = readiness.sourcePreparationV1 === true;
          if (
            source.config.providerOptions?.factorySessionGoal !== undefined &&
            !pending.ownerSourcePreparation
          ) {
            pending.work.blocked = "owner_not_checked";
            pending.detail =
              "The Factory source journal recovery capability is not checked. Update the owning plugin; the run and partial work are preserved.";
          }
          pending.work.allowedBindings = [...pending.targets.keys()].filter(
            (key) => pending.ownerModels === null || pending.ownerModels.includes(key),
          );
          this.applyNativeGoalConstraints(pending);
        }
      } catch (error) {
        this.options.logger.warn(
          { err: error, agentId: pending.source.id },
          "Run recovery owner not checked",
        );
        pending.work.blocked = "owner_not_checked";
        pending.detail =
          "Run recovery authorization: not checked. Update or reconnect the Factory plugin; your conversation and files are retained.";
      }
    }
    return pending.work;
  }

  private async targetIntegrationPolicySupported(config: ManagedAgent["config"]): Promise<boolean> {
    if (!config.nativeIntegrationPolicy) return true;
    try {
      return await withTimeout({
        promise: this.options.manager.nativeIntegrationPolicySupport(config),
        timeoutMs: 15_000,
        label: "native integration isolation",
      });
    } catch {
      return false;
    }
  }

  private async resolveRecoveryTarget(
    input: Parameters<QuotaRecoveryRuntimeOptions["target"]>[0],
  ): Promise<AgentSessionHandoffInput["target"] | null> {
    const target = this.options.target(input);
    if (!target) return null;
    const config = {
      ...input.source.config,
      ...target,
      providerOptions: target.providerOptions,
      featureValues: target.featureValues,
      cwd: input.source.cwd,
    };
    return (await this.targetIntegrationPolicySupported(config)) ? target : null;
  }

  private async prepareTargets(cwd: string, catalog: ProviderSnapshotEntry[]): Promise<void> {
    for (const pending of this.pending.values()) {
      if (pending.work.cwd !== cwd || pending.canceled) continue;
      const source = this.options.manager.getReservedQuotaSource(
        pending.source.id,
        pending.reservation,
      );
      if (!source) continue;
      for (const entry of catalog) {
        if (!entry.enabled || entry.status !== "ready") continue;
        for (const model of entry.models ?? []) {
          if (!hasRecoveryModelAccess(entry, model)) continue;
          if (
            pending.ownerModels !== null &&
            !pending.ownerModels.includes(`${entry.provider}/${model.id}`)
          )
            continue;
          const binding = { provider: entry.provider, model: model.id };
          const target = await this.resolveRecoveryTarget({
            source,
            binding,
            entry,
            outputSchema: pending.outputSchema,
          });
          if (target) {
            const key = `${binding.provider}/${binding.model}`;
            pending.targets.set(key, target);
            await this.prepareNativeGoalTarget(pending, source, target, key, cwd);
          }
        }
      }
      pending.work.allowedBindings = [...pending.targets.keys()];
      pending.work.enforcements = [...pending.targets.keys()].map((binding) =>
        Object.assign(
          {
            binding,
            independenceClass: null,
            // The owner admits its captured task; native goals additionally require target support.
            goal: pending.owner !== null,
            tokens: false,
            spendMicros: false,
            attempts: false,
            deadline: false,
          },
          pending.ownerEnforcements?.find((entry) => entry.binding === binding),
          pending.nativePlan ? pending.goalSupport?.get(binding) : undefined,
        ),
      );
      const unrestricted = planQuotaRecovery({
        ...pending.work,
        allowedBindings: undefined,
        providers: catalog,
      });
      if (unrestricted.kind === "switch" && pending.targets.size === 0)
        pending.work.blocked = "permissions_not_checked";
    }
  }

  private async run(pending: PendingRecovery): Promise<QuotaRecoveryResult> {
    const { manager } = this.options;
    await manager.waitForAgentRunSettlement(pending.source.id);
    if (!(await this.inspect(pending.work.scopeKey)))
      return { kind: "blocked", reason: "state_changed" };
    const rows = await manager.getTimelineRows(pending.source.id);
    await this.inspectNativeGoal(pending, rows);
    if (!(await this.inspect(pending.work.scopeKey)))
      return { kind: "blocked", reason: "state_changed" };
    const context = buildQuotaRecoveryContext(pending.source, rows, {
      verifiedNativeGoal: Boolean(pending.nativePlan),
    });
    if (context.kind === "not_recorded") pending.work.blocked ??= "context_not_recorded";
    else {
      pending.work.taskId = context.taskId;
      pending.context = context.text;
      pending.outputSchema = context.outputSchema;
      pending.work.constraints ??= this.defaultRecoveryConstraints(pending);
      const goal = pending.work.constraints.goal;
      if (goal.kind === "recorded")
        pending.work.taskId = JSON.stringify(["goal", goal.id, goal.revision]);
      else if (pending.owner)
        pending.work.taskId = JSON.stringify([
          "owner",
          pending.owner.authorization.pluginId,
          pending.owner.authorization.ownerId,
        ]);
    }
    let result = await this.healer.recover(pending.work.scopeKey, pending.work.failureId);
    if (pending.owner) {
      try {
        await pending.owner.settle(result, pending.canceled);
      } catch (error) {
        this.options.logger.warn(
          { err: error, agentId: pending.source.id },
          "Run recovery acknowledgement not recorded",
        );
        pending.ownerReceiptMissing = true;
        pending.detail =
          "Recovery acknowledgement: not recorded. Replacement ownership requires reconciliation; automatic continuation and replay are withheld. Your conversation and files are retained.";
        if (result.kind === "healed")
          result = { kind: "blocked", reason: "continuation_unconfirmed" };
      }
    }
    if (
      result.kind === "healed" &&
      pending.factory &&
      !(await this.verifyFactoryOwner(pending, result.binding))
    )
      result = { kind: "blocked", reason: "state_changed" };
    if (pending.canceled || this.disposed || this.pending.get(pending.work.scopeKey) !== pending)
      return { kind: "blocked", reason: "state_changed" };
    await this.report(
      pending,
      result,
      pending.detail ?? (context.kind === "not_recorded" ? context.detail : undefined),
    );
    return result;
  }

  private async inspectNativeGoal(
    pending: PendingRecovery,
    rows: readonly AgentTimelineRow[],
  ): Promise<void> {
    const session = this.options.manager.getReservedQuotaSource(
      pending.source.id,
      pending.reservation,
    )?.session;
    const inspect = session?.inspectRecoveryGoal;
    if (!inspect) return;
    let observation: AgentRecoveryGoalObservation;
    try {
      observation = await withTimeout({
        promise: inspect.call(session),
        timeoutMs: 15_000,
        label: "native recovery goal inspection",
      });
    } catch {
      observation = { kind: "not_recorded" };
    }
    if (pending.canceled || this.disposed) return;
    pending.nativeGoalRevision = observation.revision;
    try {
      await this.writeNativeGoalEvidence(pending, { observation });
    } catch {
      pending.work.blocked = "goal_not_recorded";
      pending.detail =
        "Native goal recovery evidence could not be recorded. No replacement was started.";
      return;
    }
    if (observation.kind === "none") {
      if (pending.ownerNativeGoal) {
        pending.work.blocked = "goal_not_recorded";
        pending.detail =
          "The station's acknowledged native goal is missing from the provider snapshot. No replacement was started.";
      }
      return;
    }
    if (observation.kind === "not_recorded") {
      pending.work.blocked = "goal_not_recorded";
      pending.detail = observation.evidence
        ? "Native goal evidence is retained. Portable state and remaining budget: not recorded. No replacement was started."
        : "Native goal state and remaining budget: not recorded. No replacement was started.";
      return;
    }
    if (
      pending.ownerNativeGoal &&
      pending.ownerNativeGoal.objective !== observation.goal.objective
    ) {
      pending.work.blocked = "goal_not_recorded";
      pending.detail =
        "The native goal no longer matches the captured station goal. The newer goal and partial work are preserved.";
      return;
    }
    const identity = this.nativeGoalIdentity(pending, observation, rows);
    const planned = planNativeGoalRecovery(observation, identity, { goal: true, tokens: true });
    if (planned.kind !== "ready") {
      pending.work.blocked = planned.kind === "blocked" ? planned.reason : "goal_not_recorded";
      pending.detail =
        recoveryConstraintMessages[pending.work.blocked as keyof typeof recoveryConstraintMessages];
      const budget =
        observation.goal.tokenBudget === null
          ? `${observation.goal.tokensUsed} tokens used; native token limit explicitly unbounded`
          : `${observation.goal.tokensUsed} of ${observation.goal.tokenBudget} tokens used`;
      pending.detail = `${pending.detail} Native goal is ${observation.goal.status.replaceAll("_", " ")}; ${budget}.`;
      return;
    }
    pending.nativeObservation = observation;
    pending.nativePlan = planned.plan;
    this.applyNativeGoalConstraints(pending);
  }

  private nativeGoalIdentity(
    pending: PendingRecovery,
    observation: Extract<AgentRecoveryGoalObservation, { kind: "recorded" }>,
    rows: readonly AgentTimelineRow[],
  ): { id: string; revision: string } {
    const captured = pending.work.constraints?.goal;
    if (captured?.kind === "recorded") return { id: captured.id, revision: captured.revision };
    const requestId = nativeGoalRequestId(rows, observation.goal.objective);
    const nativeId = requestId
      ? createHash("sha256").update(requestId).digest("hex")
      : `${observation.goal.sessionId}:${observation.goal.createdAt}`;
    return { id: `native:${pending.source.id}:${nativeId}`, revision: "1" };
  }

  private async writeNativeGoalEvidence(
    pending: PendingRecovery,
    evidence: Record<string, unknown>,
  ): Promise<void> {
    await writeJsonFileAtomic(
      path.join(
        this.options.home,
        "quota-recovery",
        `goal-${createHash("sha256").update(pending.work.scopeKey).digest("hex")}.json`,
      ),
      { agentId: pending.source.id, failureId: pending.work.failureId, ...evidence },
    );
  }

  private async prepareNativeGoalTarget(
    pending: PendingRecovery,
    source: ManagedAgent,
    target: AgentSessionHandoffInput["target"],
    key: string,
    cwd: string,
  ): Promise<void> {
    if (!pending.nativePlan) return;
    pending.goalSupport ??= new Map();
    try {
      const support = await withTimeout({
        promise: this.options.manager.recoveryGoalSupport({ ...source.config, ...target, cwd }),
        timeoutMs: 15_000,
        label: "native recovery goal support",
      });
      pending.goalSupport.set(
        key,
        support.activationStartsTurn && pending.outputSchema !== undefined
          ? { goal: false, tokens: false }
          : support,
      );
    } catch {
      pending.goalSupport.set(key, { goal: false, tokens: false });
    }
  }

  private defaultRecoveryConstraints(pending: PendingRecovery): RecoveryConstraints {
    return {
      goal: { kind: "none" },
      tokens: { kind: "unbounded" },
      spendMicros: { kind: "unbounded" },
      attempts: { kind: "unbounded" },
      deadline: { kind: "unbounded" },
      pin: {
        kind: "preferred",
        binding: `${pending.work.current.provider}/${pending.work.current.model}`,
      },
      allowedModels: pending.ownerModels,
      independentReview: { required: false, authorClass: null },
    };
  }

  private applyNativeGoalConstraints(pending: PendingRecovery): void {
    const plan = pending.nativePlan;
    if (!plan) return;
    const base = pending.work.constraints ?? this.defaultRecoveryConstraints(pending);
    if (base.tokens.kind === "not_recorded" || base.goal.kind === "not_recorded") {
      pending.work.blocked =
        base.goal.kind === "not_recorded" ? "goal_not_recorded" : "budget_not_recorded";
      return;
    }
    if (
      base.tokens.kind === "recorded" &&
      (base.tokens.limit !== plan.tokenBudget || base.tokens.used > plan.tokensUsed)
    ) {
      pending.work.blocked = "limits_not_checked";
      return;
    }
    pending.work.constraints = {
      goal:
        base.goal.kind === "recorded"
          ? base.goal
          : {
              kind: "recorded",
              id: plan.id,
              revision: plan.revision,
              objective: plan.objective,
              status: "active",
            },
      tokens:
        plan.tokenBudget === null
          ? { kind: "unbounded" }
          : { kind: "recorded", limit: plan.tokenBudget, used: plan.tokensUsed },
      spendMicros: base.spendMicros ?? { kind: "unbounded" },
      attempts: base.attempts ?? { kind: "unbounded" },
      deadline: base.deadline ?? { kind: "unbounded" },
      pin: base.pin ?? {
        kind: "preferred",
        binding: `${pending.work.current.provider}/${pending.work.current.model}`,
      },
      allowedModels: base.allowedModels ?? pending.ownerModels,
      independentReview: base.independentReview ?? { required: false, authorClass: null },
    };
  }

  private async report(
    pending: PendingRecovery,
    result: QuotaRecoveryResult,
    detail?: string,
  ): Promise<void> {
    if (result.kind === "not_quota") return;
    const messages: Record<
      Exclude<QuotaRecoveryResult, { kind: "not_quota" } | { kind: "healed" }>["reason"],
      string
    > = {
      ...recoveryConstraintMessages,
      goal_not_recorded: detail ?? recoveryConstraintMessages.goal_not_recorded,
      goal_inactive: detail ?? recoveryConstraintMessages.goal_inactive,
      budget_exhausted: detail ?? recoveryConstraintMessages.budget_exhausted,
      limits_not_checked: detail ?? recoveryConstraintMessages.limits_not_checked,
      paused: "Recovery paused.",
      canceled: "Recovery canceled.",
      archived: "This chat was archived.",
      cleanup_unconfirmed: "Previous work cleanup: not confirmed. Another writer was not started.",
      context_not_recorded:
        detail ?? "Task context: not recorded. Your conversation and work are retained.",
      permissions_not_checked:
        "Replacement permissions: not checked. Your conversation and work are retained.",
      catalog_not_checked:
        "Available models: not checked. Your conversation and work are retained.",
      owner_not_checked:
        detail ??
        "Run recovery authorization: not checked. Update or reconnect the Factory plugin; your conversation and files are retained.",
      no_available_model:
        "No eligible signed-in replacement model is confirmed. Your conversation and work are retained.",
      state_changed: "Newer chat activity replaced this recovery attempt.",
      continuation_unconfirmed:
        "Replacement startup: not confirmed. Automatic replay was withheld.",
      switch_limit:
        "Recovery reached its model-switch limit. Your conversation and work are retained.",
    };
    let text =
      result.kind === "healed"
        ? `Continuing with ${result.binding.provider} · ${result.binding.model} after the previous provider's usage limit.`
        : messages[result.reason];
    if (pending.ownerReceiptMissing)
      text =
        "Run recovery acknowledgement: not recorded. Replacement ownership requires reconciliation; automatic continuation and replay are withheld. The conversation and partial files are retained.";
    this.options.logger.info({ agentId: pending.source.id, result }, "Quota recovery settled");
    const live = this.options.manager.getAgent(pending.source.id);
    if (live && live.lifecycle !== "closed")
      await this.options.manager.appendTimelineItem(pending.source.id, {
        type: "assistant_message",
        text: `[Healer] ${text}`,
        source: "system",
      });
  }
}
