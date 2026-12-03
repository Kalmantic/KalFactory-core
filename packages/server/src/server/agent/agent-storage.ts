import { randomUUID } from "node:crypto";
import {
  assertRecoveryResultClaim,
  recoveryResultCandidate,
  RecoveryResultClaimSchema,
  type RecoveryResultClaim,
} from "./recovery-result-reconciliation.js";
import {
  assertRecoveryGoalSettlementClaim,
  assertRecoveryGoalSettlementResult,
  RecoveryGoalSettlementClaimSchema,
  recoveryGoalSettlementStateDigest,
  type RecoveryGoalSettlementClaim,
} from "./recovery-goal-settlement.js";
import {
  inspectRetainedRecoveryTurn,
  inspectRecoveryGoalSettlement,
  isRetainedGoalCompletion,
  RecoveryOwnerSchema,
  RecoveryResultTimesSchema,
  recoveryControlRevisionOf,
} from "./recovery-turn-owner.js";
import type { AgentRecoveryRetainedTurnEvidence } from "@openkals/protocol/messages";
import {
  appendRecoveryTurnResult,
  inspectRecoveryTurnResultEvidence,
} from "./recovery-turn-result.js";
import type {
  AgentRecoveryTurnResult,
  AgentRecoveryTurnResultEvidence,
} from "@openkals/protocol/messages";
import { inspectRecoveryHandoffEvidence } from "./recovery-handoff-evidence.js";
import {
  AgentRecoveryHandoffReceiptSchema,
  type AgentRecoveryHandoffReceipt,
} from "@openkals/protocol/messages";
import { promises as fs, type Dirent } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import type { Logger } from "pino";

import { writeJsonFileAtomic } from "../atomic-file.js";
import { AgentFeatureSchema, AgentStatusSchema } from "../messages.js";
import { toStoredAgentRecord } from "./agent-projections.js";
import type { ManagedAgent } from "./agent-manager.js";
import type { AgentSessionConfig, AgentRecoveryNativeResult } from "./agent-sdk-types.js";
import { AgentOwnerSchema, daemonExecutionKey, type DaemonAgentOwner } from "./agent-owner.js";

const SERIALIZABLE_CONFIG_SCHEMA = z
  .object({
    nativeIntegrationPolicy: z.literal("explicit-only").nullable().optional(),
    openkalsTools: z.enum(["all", "none"]).nullable().optional(),
    modeId: z.string().nullable().optional(),
    model: z.string().nullable().optional(),
    thinkingOptionId: z.string().nullable().optional(),
    featureValues: z.record(z.string(), z.unknown()).nullable().optional(),
    providerOptions: z.record(z.string(), z.json()).nullable().optional(),
    toolPolicy: z
      .object({
        preapproved: z.array(
          z.object({ kind: z.literal("mcp"), server: z.string(), tool: z.string() }).strict(),
        ),
      })
      .strict()
      .nullable()
      .optional(),
    systemPrompt: z.string().nullable().optional(),
    mcpServers: z.record(z.string(), z.any()).nullable().optional(),
  })
  .nullable()
  .optional();

const PERSISTENCE_HANDLE_SCHEMA = z
  .object({
    provider: z.string(),
    sessionId: z.string(),
    nativeHandle: z.any().optional(),
    metadata: z.record(z.string(), z.any()).optional(),
  })
  .nullable()
  .optional();

const STORED_AGENT_SCHEMA = z.object({
  id: z.string(),
  origin: z.enum(["created", "imported"]).optional(),
  recoveryContextComplete: z.boolean().optional(),
  provider: z.string(),
  cwd: z.string(),
  workspaceId: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastActivityAt: z.string().optional(),
  lastUserMessageAt: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  labels: z.record(z.string(), z.string()).default({}),
  lastStatus: AgentStatusSchema.default("closed"),
  lastModeId: z.string().nullable().optional(),
  config: SERIALIZABLE_CONFIG_SCHEMA,
  // Preserve opaque future evidence on normal snapshots; readers validate before using it.
  recoveryHandoffs: z.array(z.unknown()).optional(),
  recoveryTurnResults: z.array(z.unknown()).optional(),
  recoveryResultTimes: z.array(z.unknown()).optional(),
  recoveryControlRevision: z.unknown().optional(),
  recoveryOwner: z.unknown().optional(),
  recoveryGoalSettlement: z.unknown().optional(),
  recoveryResultReconciliation: z.unknown().optional(),
  runtimeInfo: z
    .object({
      provider: z.string(),
      sessionId: z.string().nullable(),
      model: z.string().nullable().optional(),
      thinkingOptionId: z.string().nullable().optional(),
      modeId: z.string().nullable().optional(),
      extra: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
  features: z.array(AgentFeatureSchema).optional(),
  persistence: PERSISTENCE_HANDLE_SCHEMA,
  lastError: z.string().nullable().optional(),
  requiresAttention: z.boolean().optional(),
  attentionReason: z.enum(["finished", "error", "permission"]).nullable().optional(),
  attentionTimestamp: z.string().nullable().optional(),
  internal: z.boolean().optional(),
  archivedAt: z.string().nullable().optional(),
  owner: AgentOwnerSchema.optional(),
});

export type SerializableAgentConfig = Pick<
  AgentSessionConfig,
  | "openkalsTools"
  | "nativeIntegrationPolicy"
  | "modeId"
  | "model"
  | "thinkingOptionId"
  | "featureValues"
  | "providerOptions"
  | "toolPolicy"
  | "systemPrompt"
  | "mcpServers"
>;

export type RuntimeProcessCleanupStatus =
  | "observed-stopped"
  | "cleanup-unconfirmed"
  | "invalid-recording";

export type StoredAgentRecord = z.infer<typeof STORED_AGENT_SCHEMA>;

function sealRecoveryHandoff(
  existing: StoredAgentRecord,
  expected: import("./agent-sdk-types.js").AgentPersistenceHandle,
  receipt: AgentRecoveryHandoffReceipt,
): AgentRecoveryHandoffReceipt[] {
  const sealed = AgentRecoveryHandoffReceiptSchema.parse(receipt);
  if (
    sealed.agentId !== existing.id ||
    sealed.target.nativeProvider !== expected.provider ||
    sealed.target.nativeSessionId !== expected.sessionId
  )
    throw new Error("Recovery handoff evidence does not match native startup");
  const previous = (existing.recoveryHandoffs ?? []).map((value) =>
    AgentRecoveryHandoffReceiptSchema.parse(value),
  );
  const same = previous.find((value) => value.requestId === sealed.requestId);
  if (same && !isDeepStrictEqual(same, sealed))
    throw new Error("A conflicting recovery handoff receipt was refused");
  return same ? previous : [...previous, sealed];
}
export function parseStoredAgentRecord(value: unknown): StoredAgentRecord {
  return STORED_AGENT_SCHEMA.parse(value);
}

/** Snapshots cannot discard observed receipts or release pending native startup. */
function preserveRecoveryEvidence(
  record: StoredAgentRecord,
  existing: StoredAgentRecord | null,
): void {
  if (existing?.recoveryHandoffs) record.recoveryHandoffs = existing.recoveryHandoffs;
  if (existing?.recoveryTurnResults) record.recoveryTurnResults = existing.recoveryTurnResults;
  if (existing?.recoveryResultTimes) record.recoveryResultTimes = existing.recoveryResultTimes;
  if (existing?.recoveryControlRevision !== undefined)
    record.recoveryControlRevision = existing.recoveryControlRevision;
  if (existing?.recoveryOwner !== undefined) record.recoveryOwner = existing.recoveryOwner;
  if (existing?.recoveryGoalSettlement !== undefined)
    record.recoveryGoalSettlement = existing.recoveryGoalSettlement;
  if (existing?.recoveryResultReconciliation !== undefined)
    record.recoveryResultReconciliation = existing.recoveryResultReconciliation;
  // Registration and provider metadata can arrive before native startup.
  // Only its explicit acknowledgement may clear this durable no-replay fence.
  if (existing?.persistence?.metadata?.runtimeSessionHandoffUnconfirmed === true) {
    const handle = record.persistence ?? existing.persistence;
    record.persistence = {
      ...handle,
      metadata: { ...handle.metadata, runtimeSessionHandoffUnconfirmed: true },
    };
  }
}

export class AgentStorage {
  private cache: Map<string, StoredAgentRecord> = new Map();
  private pathById: Map<string, string> = new Map();
  private pathsById: Map<string, Set<string>> = new Map();
  private pendingWrites: Map<string, Promise<void>> = new Map();
  private deleting: Set<string> = new Set();
  private daemonAgentIdsByExecution: Map<string, string> = new Map();
  private daemonExecutionKeysByAgentId: Map<string, string> = new Map();
  private loaded = false;
  private baseDir: string;
  private loadPromise: Promise<StoredAgentRecord[]> | null = null;
  private logger: Logger;

  constructor(baseDir: string, logger: Logger) {
    this.baseDir = baseDir;
    this.logger = logger.child({ module: "agent", component: "agent-storage" });
  }

  async initialize(): Promise<void> {
    await this.load();
  }

  async list(): Promise<StoredAgentRecord[]> {
    await this.load();
    return Array.from(this.cache.values());
  }

  async get(agentId: string): Promise<StoredAgentRecord | null> {
    await this.load();
    return this.cache.get(agentId) ?? null;
  }

  async listByProviderSession(
    provider: string,
    providerHandleId: string,
  ): Promise<StoredAgentRecord[]> {
    await this.load();
    return Array.from(this.cache.values()).filter(
      (record) =>
        record.persistence?.provider === provider &&
        (record.persistence.sessionId === providerHandleId ||
          record.persistence.nativeHandle === providerHandleId),
    );
  }

  async listByWorkspace(workspaceId: string): Promise<StoredAgentRecord[]> {
    await this.load();
    return Array.from(this.cache.values()).filter((record) => record.workspaceId === workspaceId);
  }

  async findByDaemonExecution(owner: DaemonAgentOwner): Promise<StoredAgentRecord | null> {
    await this.load();
    const agentId = this.daemonAgentIdsByExecution.get(daemonExecutionKey(owner));
    return agentId ? (this.cache.get(agentId) ?? null) : null;
  }

  async upsert(record: StoredAgentRecord): Promise<void> {
    await this.load();
    await this.queueRecordWrite(record);
  }

  /** Consume a clean idle shutdown before a replacement process can be spawned. */
  async claimFactoryPiResume(expected: StoredAgentRecord): Promise<boolean> {
    await this.load();
    let claimed = false;
    await this.queueRecordMutation(expected.id, (existing) => {
      if (!existing) throw new Error(`Agent ${expected.id} not found`);
      const handle = existing.persistence;
      if (
        !isDeepStrictEqual(existing, expected) ||
        existing.provider !== "pi" ||
        existing.lastStatus !== "closed" ||
        existing.archivedAt ||
        !handle ||
        handle.metadata?.runtimeIdleCloseVerified !== true ||
        handle.metadata.runtimeCleanupUnconfirmed === true
      )
        return existing;
      const { runtimeIdleCloseVerified: _receipt, ...metadata } = handle.metadata;
      claimed = true;
      return {
        ...existing,
        lastStatus: "initializing",
        persistence: { ...handle, metadata: { ...metadata, runtimeCleanupUnconfirmed: true } },
      };
    });
    return claimed;
  }

  async markRuntimeCleanupUnconfirmed({
    agentId,
    message,
    sessionHandoff,
  }: {
    agentId: string;
    message: string;
    sessionHandoff?: true;
  }): Promise<void> {
    await this.load();
    await this.queueRecordMutation(agentId, (existing) => {
      if (!existing) throw new Error(`Agent ${agentId} not found`);
      if (!existing.persistence) return existing;
      const alreadyFenced = existing.persistence.metadata?.runtimeCleanupUnconfirmed === true;
      return {
        ...existing,
        lastStatus: existing.lastStatus === "closed" ? "closed" : "error",
        lastError: alreadyFenced ? existing.lastError : (existing.lastError ?? message),
        persistence: {
          ...existing.persistence,
          metadata: {
            ...existing.persistence.metadata,
            runtimeCleanupUnconfirmed: true,
            ...(sessionHandoff ? { runtimeSessionHandoffUnconfirmed: true } : {}),
            runtimeObservedCleanup: { status: "pending", updatedAt: new Date().toISOString() },
          },
        },
      };
    });
  }

  /** Clear only a known native identity after its lifecycle acknowledgement. */
  async confirmSessionHandoff(
    agentId: string,
    expected: import("./agent-sdk-types.js").AgentPersistenceHandle,
    receipt?: AgentRecoveryHandoffReceipt,
    controlRevision?: string,
  ): Promise<boolean> {
    await this.load();
    let confirmed = false;
    await this.queueRecordMutation(agentId, (existing) => {
      if (!existing) throw new Error(`Agent ${agentId} not found while confirming native startup`);
      if (
        !existing.persistence ||
        existing.persistence.provider !== expected.provider ||
        existing.persistence.sessionId !== expected.sessionId
      )
        return existing;
      if (controlRevision !== undefined && controlRevision !== recoveryControlRevisionOf(existing))
        return existing;
      const recoveryHandoffs = receipt
        ? sealRecoveryHandoff(existing, expected, receipt)
        : existing.recoveryHandoffs;
      confirmed = true;
      const { runtimeSessionHandoffUnconfirmed: _pending, ...metadata } =
        existing.persistence.metadata ?? {};
      const owner = RecoveryOwnerSchema.safeParse(existing.recoveryOwner);
      const sameOwner =
        owner.success &&
        owner.data.requestId === receipt?.requestId &&
        owner.data.revision === controlRevision;
      return {
        ...existing,
        ...(recoveryHandoffs ? { recoveryHandoffs } : {}),
        ...(receipt && controlRevision !== undefined && !sameOwner
          ? { recoveryOwner: { requestId: receipt.requestId, revision: controlRevision } }
          : {}),
        persistence: { ...existing.persistence, metadata },
      };
    });
    return confirmed;
  }

  async recoveryControlRevision(agentId: string): Promise<string> {
    const revision = recoveryControlRevisionOf(await this.get(agentId));
    if (!revision) throw Error("Recovery control ownership is not recorded");
    return revision;
  }

  async invalidateRecoveryControl(agentId: string): Promise<void> {
    if (!(await this.get(agentId))) return;
    await this.queueRecordMutation(agentId, (existing) => {
      if (!existing) throw Error("Recovery owner agent is not recorded");
      return { ...existing, recoveryControlRevision: randomUUID() };
    });
  }

  async confirmRecoveryOwnerStopped(
    agentId: string,
    expected: import("./agent-sdk-types.js").AgentPersistenceHandle,
  ): Promise<void> {
    if (!(await this.get(agentId))) return;
    await this.queueRecordMutation(agentId, (existing) => {
      if (!existing) throw Error("Recovery owner agent is not recorded");
      const owner = RecoveryOwnerSchema.safeParse(existing.recoveryOwner);
      if (
        !owner.success ||
        existing.lastStatus !== "closed" ||
        existing.persistence?.provider !== expected.provider ||
        existing.persistence?.sessionId !== expected.sessionId
      )
        return existing;
      return { ...existing, recoveryOwner: { ...owner.data, stopped: true } };
    });
  }

  async preservesRecoveryOwner(agentId: string, prompt: unknown): Promise<boolean> {
    return isRetainedGoalCompletion(await this.get(agentId), prompt);
  }

  async inspectRecoveryGoalSettlement(agentId: string, requestId: string) {
    return inspectRecoveryGoalSettlement(await this.get(agentId), requestId);
  }

  async claimRecoveryGoalSettlement(
    agentId: string,
    requestId: string,
    fence: string,
  ): Promise<RecoveryGoalSettlementClaim> {
    await this.load();
    let claim: RecoveryGoalSettlementClaim | undefined;
    await this.queueRecordMutation(agentId, (record) => {
      const candidate = inspectRecoveryGoalSettlement(record, requestId);
      if (!record || candidate.kind !== "settlement_pending" || candidate.fence !== fence)
        throw Error("The saved goal settlement candidate changed");
      const history = inspectRecoveryHandoffEvidence(agentId, requestId, record.recoveryHandoffs);
      if (history.kind !== "recorded") throw Error("Goal settlement ownership is not recorded");
      claim = RecoveryGoalSettlementClaimSchema.parse({
        version: 1,
        requestId,
        fence,
        controlRevision: recoveryControlRevisionOf(record),
        stateDigest: recoveryGoalSettlementStateDigest(record),
        pluginId: history.receipts[0]!.owner?.pluginId,
        expected: record.persistence?.metadata?.recoveryGoalStopReceipt?.after,
      });
      return {
        ...record,
        recoveryGoalSettlement: claim,
        persistence: {
          ...record.persistence!,
          metadata: {
            ...record.persistence?.metadata,
            runtimeCleanupUnconfirmed: true,
            runtimeSessionHandoffUnconfirmed: true,
          },
        },
      };
    });
    return claim!;
  }

  async assertRecoveryGoalSettlement(
    agentId: string,
    claim: RecoveryGoalSettlementClaim,
  ): Promise<StoredAgentRecord> {
    const record = await this.get(agentId);
    assertRecoveryGoalSettlementClaim(record, claim);
    return record;
  }

  async finishRecoveryGoalSettlement(
    agentId: string,
    claim: RecoveryGoalSettlementClaim,
    observation: import("./agent-sdk-types.js").AgentRecoveryGoalObservation,
  ): Promise<void> {
    await this.load();
    await this.queueRecordMutation(agentId, (record) => {
      assertRecoveryGoalSettlementClaim(record, claim, false);
      assertRecoveryGoalSettlementResult(claim, observation);
      const {
        runtimeCleanupUnconfirmed: _cleanup,
        runtimeSessionHandoffUnconfirmed: _startup,
        ...metadata
      } = record.persistence!.metadata!;
      return {
        ...record,
        persistence: {
          ...record.persistence!,
          metadata: {
            ...metadata,
            codexRecoveryGoal: observation,
            recoveryGoalStopReceipt: {
              version: 1,
              revisionBefore: metadata.recoveryGoalStopReceipt.revisionBefore,
              before: observation,
              after: observation,
            },
          },
        },
      };
    });
  }

  async inspectRetainedRecoveryTurn(
    agentId: string,
    requestId: string,
  ): Promise<AgentRecoveryRetainedTurnEvidence> {
    return inspectRetainedRecoveryTurn(await this.get(agentId), requestId);
  }

  async claimRecoveryResult(
    agentId: string,
    requestId: string,
    fence: string,
  ): Promise<RecoveryResultClaim> {
    await this.load();
    let claim: RecoveryResultClaim | undefined;
    await this.queueRecordMutation(agentId, (record) => {
      const candidate = recoveryResultCandidate(record, requestId);
      if (!record || candidate.fence !== fence)
        throw Error("The saved native result candidate changed");
      const times = RecoveryResultTimesSchema.parse(record.recoveryResultTimes ?? []);
      if (times.some((time) => time.requestId === requestId))
        throw Error("A conflicting result time is already recorded");
      claim = RecoveryResultClaimSchema.parse({
        ...candidate,
        version: 1,
        requestId,
        stateDigest: recoveryGoalSettlementStateDigest(record),
      });
      return {
        ...record,
        recoveryResultReconciliation: claim,
        persistence: {
          ...record.persistence!,
          metadata: {
            ...record.persistence?.metadata,
            runtimeCleanupUnconfirmed: true,
            runtimeSessionHandoffUnconfirmed: true,
          },
        },
      };
    });
    return claim!;
  }

  async assertRecoveryResult(agentId: string, claim: RecoveryResultClaim): Promise<void> {
    assertRecoveryResultClaim(await this.get(agentId), claim);
  }

  async finishRecoveryResult(
    agentId: string,
    claim: RecoveryResultClaim,
    result: AgentRecoveryNativeResult,
  ): Promise<void> {
    await this.load();
    await this.queueRecordMutation(agentId, (record) => {
      assertRecoveryResultClaim(record, claim, false);
      if (
        !Number.isSafeInteger(result.observedAt) ||
        result.observedAt < 0 ||
        result.observedAt > claim.native.closedAt
      )
        throw Error("The native result lacks a valid terminal time");
      const receipt = {
        version: 1 as const,
        agentId,
        requestId: claim.requestId,
        nativeProvider: "codex",
        nativeSessionId: claim.native.threadId,
        turnId: claim.native.turnId,
        outcome: "completed" as const,
        resultText: result.resultText,
        error: null,
      };
      const times = RecoveryResultTimesSchema.parse(record.recoveryResultTimes ?? []);
      if (times.some((time) => time.requestId === claim.requestId))
        throw Error("A conflicting result time was preserved");
      const {
        runtimeCleanupUnconfirmed: _cleanup,
        runtimeSessionHandoffUnconfirmed: _startup,
        ...metadata
      } = record.persistence!.metadata!;
      return {
        ...record,
        recoveryTurnResults: appendRecoveryTurnResult(
          record.recoveryTurnResults,
          receipt,
          record.recoveryHandoffs,
        ),
        recoveryResultTimes: [
          ...times,
          { requestId: claim.requestId, observedAt: result.observedAt },
        ],
        persistence: { ...record.persistence!, metadata },
      };
    });
  }

  async inspectRecoveryHandoff(
    agentId: string,
    requestId: string,
  ): Promise<import("@openkals/protocol/messages").AgentRecoveryHandoffEvidence> {
    const record = await this.get(agentId);
    return inspectRecoveryHandoffEvidence(agentId, requestId, record?.recoveryHandoffs);
  }

  async saveRecoveryTurnResult(
    result: AgentRecoveryTurnResult,
    observedAt = Date.now(),
  ): Promise<void> {
    await this.load();
    await this.queueRecordMutation(result.agentId, (existing) => {
      if (!existing) throw Error("Recovery result agent is not recorded");
      const times = RecoveryResultTimesSchema.parse(existing.recoveryResultTimes ?? []);
      if (
        !Number.isSafeInteger(observedAt) ||
        observedAt < 0 ||
        new Set(times.map((row) => row.requestId)).size !== times.length
      )
        throw Error("Recovery terminal observation time is not recorded");
      return {
        ...existing,
        recoveryResultTimes: times.some((row) => row.requestId === result.requestId)
          ? times
          : [...times, { requestId: result.requestId, observedAt }],
        recoveryTurnResults: appendRecoveryTurnResult(
          existing.recoveryTurnResults,
          result,
          existing.recoveryHandoffs,
        ),
      };
    });
  }

  async inspectRecoveryTurnResult(
    agentId: string,
    requestId: string,
  ): Promise<AgentRecoveryTurnResultEvidence> {
    const record = await this.get(agentId);
    return inspectRecoveryTurnResultEvidence(
      agentId,
      requestId,
      record?.recoveryTurnResults,
      record?.recoveryHandoffs,
    );
  }

  async recordRuntimeProcessCleanup({
    agentId,
    observation,
    status,
  }: {
    agentId: string;
    observation: unknown;
    status: RuntimeProcessCleanupStatus;
  }): Promise<void> {
    await this.load();
    await this.queueRecordMutation(agentId, (existing) => {
      if (!existing) throw new Error(`Agent ${agentId} not found`);
      const handle = existing.persistence;
      // A late result cannot replace newer ownership or clear its safety fence.
      if (!handle || !isDeepStrictEqual(handle.metadata?.runtimeObservedProcessTree, observation))
        return existing;
      return {
        ...existing,
        persistence: {
          ...handle,
          metadata: {
            ...handle.metadata,
            runtimeCleanupUnconfirmed: true,
            runtimeObservedCleanup: { status, updatedAt: new Date().toISOString() },
          },
        },
      };
    });
  }

  private queueRecordWrite(record: StoredAgentRecord): Promise<void> {
    return this.queueRecordMutation(record.id, (existing) => {
      const next = { ...record };
      preserveRecoveryEvidence(next, existing);
      return next;
    });
  }

  private queueRecordMutation(
    agentId: string,
    mutate: (existing: StoredAgentRecord | null) => StoredAgentRecord,
  ): Promise<void> {
    const prev = this.pendingWrites.get(agentId) ?? Promise.resolve();
    const next = prev.then(async () => {
      if (this.deleting.has(agentId)) {
        return undefined;
      }

      const record = mutate(this.cache.get(agentId) ?? null);
      await this.writeRecord(record);
      return undefined;
    });

    const tracked = next.finally(() => {
      if (this.pendingWrites.get(agentId) === tracked) {
        this.pendingWrites.delete(agentId);
      }
    });

    this.pendingWrites.set(agentId, tracked);
    return tracked;
  }

  private async writeRecord(record: StoredAgentRecord): Promise<void> {
    const agentId = record.id;
    const nextPath = this.buildRecordPath(record);
    const previousPath = this.pathById.get(agentId);

    await writeJsonFileAtomic(nextPath, record);
    this.addIndexedPath(agentId, nextPath);

    if (previousPath && previousPath !== nextPath) {
      try {
        await fs.unlink(previousPath);
      } catch {
        // ignore cleanup errors
      }
      this.removeIndexedPath(agentId, previousPath);
    }

    this.cache.set(agentId, record);
    this.indexOwner(record);
    this.pathById.set(agentId, nextPath);
  }

  beginDelete(agentId: string): void {
    this.deleting.add(agentId);
  }

  async remove(agentId: string): Promise<void> {
    await this.load();
    this.beginDelete(agentId);
    await (this.pendingWrites.get(agentId) ?? Promise.resolve());
    const paths = Array.from(this.pathsById.get(agentId) ?? []);
    await Promise.all(
      paths.map(async (filePath) => {
        try {
          await fs.unlink(filePath);
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code && code !== "ENOENT") {
            this.logger.warn(
              { err: error, agentId, filePath },
              "Failed to remove agent record file",
            );
          }
        }
      }),
    );

    this.cache.delete(agentId);
    this.removeOwnerIndex(agentId);
    this.pathById.delete(agentId);
    this.pathsById.delete(agentId);
  }

  async applySnapshot(
    agent: ManagedAgent,
    options?: { title?: string | null; internal?: boolean },
  ): Promise<void> {
    await this.load();
    const hasTitleOverride =
      options !== undefined && Object.prototype.hasOwnProperty.call(options, "title");
    const hasInternalOverride =
      options !== undefined && Object.prototype.hasOwnProperty.call(options, "internal");
    await this.queueRecordMutation(agent.id, (existing) => {
      const record = toStoredAgentRecord(agent, {
        title: hasTitleOverride ? (options?.title ?? null) : (existing?.title ?? null),
        createdAt: existing?.createdAt,
        internal: hasInternalOverride ? options?.internal : (agent.internal ?? existing?.internal),
      });
      preserveRecoveryEvidence(record, existing);

      // Preserve soft-delete/archive status across snapshot flushes. The
      // projection runs inside the per-agent write queue so it cannot commit a
      // stale pre-archive record after the archive mutation.
      if (existing && existing.archivedAt !== undefined) {
        record.archivedAt = existing.archivedAt;
      }
      return record;
    });
  }

  async setTitle(agentId: string, title: string): Promise<void> {
    await this.load();
    await this.waitForPendingWrite(agentId);
    const record = await this.get(agentId);
    if (!record) {
      throw new Error(`Agent ${agentId} not found`);
    }
    await this.upsert({ ...record, title });
  }

  async flush(): Promise<void> {
    await this.load().catch(() => undefined);
    const writes = Array.from(this.pendingWrites.values());
    await Promise.allSettled(writes);
  }

  private async load(): Promise<StoredAgentRecord[]> {
    if (this.loaded) {
      return Array.from(this.cache.values());
    }

    if (!this.loadPromise) {
      this.loadPromise = this.doLoad();
    }

    return this.loadPromise;
  }

  private async doLoad(): Promise<StoredAgentRecord[]> {
    this.cache.clear();
    this.pathById.clear();
    this.pathsById.clear();
    this.daemonAgentIdsByExecution.clear();
    this.daemonExecutionKeysByAgentId.clear();

    try {
      const records = await this.scanDisk();
      this.loaded = true;
      return records;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        this.loaded = true;
        return [];
      }
      this.logger.error({ err: error }, "Failed to load agents");
      this.loaded = true;
      return [];
    }
  }

  private async scanDisk(): Promise<StoredAgentRecord[]> {
    const records: StoredAgentRecord[] = [];
    let entries: Dirent[] = [];
    try {
      entries = await fs.readdir(this.baseDir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return [];
      }
      throw error;
    }

    const rootRecordPaths = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map((entry) => path.join(this.baseDir, entry.name));

    const projectDirs = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(this.baseDir, entry.name));

    const projectFileLists = await Promise.all(
      projectDirs.map(async (projectDir) => {
        try {
          const files = await fs.readdir(projectDir, { withFileTypes: true });
          return files
            .filter((file) => file.isFile() && file.name.endsWith(".json"))
            .map((file) => path.join(projectDir, file.name));
        } catch {
          return [];
        }
      }),
    );

    const allFilePaths = [...rootRecordPaths, ...projectFileLists.flat()];
    const loaded = await Promise.all(
      allFilePaths.map(async (filePath) => {
        const record = await this.readRecordFile(filePath);
        return record ? { record, filePath } : null;
      }),
    );

    for (const item of loaded) {
      if (!item) continue;
      const { record, filePath } = item;
      records.push(record);
      this.cache.set(record.id, record);
      this.indexOwner(record);
      this.pathById.set(record.id, filePath);
      this.addIndexedPath(record.id, filePath);
    }

    return records;
  }

  private async readRecordFile(filePath: string): Promise<StoredAgentRecord | null> {
    try {
      const content = await fs.readFile(filePath, "utf8");
      const parsed = JSON.parse(content);
      return parseStoredAgentRecord(parsed);
    } catch (error) {
      this.logger.error({ err: error, filePath }, "Skipping invalid agent record");
      return null;
    }
  }

  private buildRecordPath(record: StoredAgentRecord): string {
    const projectDir = projectDirNameFromCwd(record.cwd);
    return path.join(this.baseDir, projectDir, `${record.id}.json`);
  }

  private addIndexedPath(agentId: string, filePath: string): void {
    const paths = this.pathsById.get(agentId) ?? new Set<string>();
    paths.add(filePath);
    this.pathsById.set(agentId, paths);
  }

  private removeIndexedPath(agentId: string, filePath: string): void {
    const paths = this.pathsById.get(agentId);
    if (!paths) {
      return;
    }
    paths.delete(filePath);
    if (paths.size === 0) {
      this.pathsById.delete(agentId);
    }
  }

  private indexOwner(record: StoredAgentRecord): void {
    this.removeOwnerIndex(record.id);
    if (record.owner?.kind === "daemon") {
      const key = daemonExecutionKey(record.owner);
      const previousAgentId = this.daemonAgentIdsByExecution.get(key);
      if (previousAgentId && previousAgentId !== record.id) {
        this.daemonExecutionKeysByAgentId.delete(previousAgentId);
      }
      this.daemonAgentIdsByExecution.set(key, record.id);
      this.daemonExecutionKeysByAgentId.set(record.id, key);
    }
  }

  private removeOwnerIndex(agentId: string): void {
    const key = this.daemonExecutionKeysByAgentId.get(agentId);
    if (!key) return;
    if (this.daemonAgentIdsByExecution.get(key) === agentId) {
      this.daemonAgentIdsByExecution.delete(key);
    }
    this.daemonExecutionKeysByAgentId.delete(agentId);
  }

  private async waitForPendingWrite(agentId: string): Promise<void> {
    await (this.pendingWrites.get(agentId) ?? Promise.resolve()).catch(() => undefined);
  }
}

function projectDirNameFromCwd(cwd: string): string {
  // path.win32.parse handles drive letters, UNC roots, and Unix roots on all platforms
  const { root } = path.win32.parse(cwd);
  const withoutRoot = cwd.slice(root.length).replace(/[\\/]+$/, "");
  // Sanitize root: strip colons and separators, keep letters (e.g. "C:\" → "C", "\\server\share\" → "server-share")
  const sanitizedRoot = root.replace(/[:\\/]+/g, "-").replace(/^-+|-+$/g, "");
  const prefix = sanitizedRoot ? sanitizedRoot + "-" : "";
  if (!withoutRoot) {
    return sanitizedRoot || "root";
  }
  return prefix + withoutRoot.replace(/[\\/]+/g, "-");
}
