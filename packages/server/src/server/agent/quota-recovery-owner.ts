import { createHash } from "node:crypto";
import {
  AGENT_RECOVERY_OWNER_RPC,
  AGENT_RECOVERY_OWNER_LABELS,
  RecoveryConstraintBlockSchema,
  recoveryConstraintMessages,
  AgentRecoveryOwnerReplySchema,
  type AgentRecoveryOwnerReply,
  type AgentRecoveryOwnerRequest,
  type FactoryRecoverySourceControl,
} from "@openkals/plugin/server";
import { withTimeout } from "../../utils/promise-timeout.js";
import type { AgentSessionHandoffInput, ManagedAgent } from "./agent-manager.js";
import type { FactoryWorkAuthorityIssuer } from "./factory-work-authority.js";
import type { RecoveryBinding } from "./quota-recovery-policy.js";
import type { QuotaRecoveryResult } from "./quota-recovery.js";
import type { FactorySessionGoalState } from "./agent-sdk-types.js";

export type OwnerReadiness = Exclude<AgentRecoveryOwnerReply, { kind: "recorded" }>;
export type QuotaRecoverySource = Pick<
  ManagedAgent,
  "id" | "provider" | "cwd" | "workspaceId" | "config" | "labels" | "runtimeInfo"
>;
export interface QuotaRecoveryOwner {
  authorization: NonNullable<AgentSessionHandoffInput["runOwner"]>;
  inspect(): Promise<OwnerReadiness>;
  admit(binding: RecoveryBinding, requestId: string): Promise<boolean>;
  verify?(binding: RecoveryBinding, requestId: string): Promise<boolean>;
  prepareSource?(
    binding: RecoveryBinding,
    recoveryRevision: string,
  ): Promise<FactoryRecoverySourceControl | null>;
  sourcePaused?(state: FactorySessionGoalState): Promise<boolean>;
  settle(result: QuotaRecoveryResult, canceled: boolean): Promise<void>;
  release(): void;
}
export interface QuotaRecoveryOwners {
  acquire(
    source: QuotaRecoverySource,
    failureId: string,
    sourceRequestId?: string,
  ): QuotaRecoveryOwner | null;
}
interface OwnerPluginPort {
  listPlugins(): Array<{ id: string; status: string }>;
  subscribe(listener: (pluginId: string) => void): () => void;
  invokePluginRpc(pluginId: string, method: string, input: unknown): Promise<unknown>;
}
interface OwnerOptions {
  plugins: OwnerPluginPort;
  authorities: FactoryWorkAuthorityIssuer;
}

/** Only daemon-captured terminal failures acquire an owner lease; no client RPC grants one. */
export function createQuotaRecoveryOwners(options: OwnerOptions): QuotaRecoveryOwners {
  return {
    acquire(source, failureId, sourceRequestId) {
      const factory = source.labels[AGENT_RECOVERY_OWNER_LABELS.scope] === "factory";
      const ownerId = factory
        ? source.labels[AGENT_RECOVERY_OWNER_LABELS.ownerId]
        : source.labels["openkals.coworker.run-id"];
      const model = source.runtimeInfo?.model ?? source.config.model;
      // COMPAT(coworkerRecoveryOwner): before v2.6.25 only the bundled Factory created CoWorkers; remove after 2027-05-18.
      const pluginId = factory
        ? source.labels[AGENT_RECOVERY_OWNER_LABELS.pluginId]
        : (source.labels["openkals.coworker.plugin-id"] ?? "software-factory");
      if (
        !model ||
        !ownerId ||
        !pluginId ||
        (factory &&
          (!source.labels["openkals.factory.id"] || !source.labels["openkals.factory.station"])) ||
        !source.workspaceId ||
        !options.plugins
          .listPlugins()
          .some((plugin) => plugin.id === pluginId && plugin.status === "running")
      )
        return null;
      return createRunOwner({
        options,
        source,
        ownerId,
        pluginId,
        scope: factory ? "factory" : "coworker",
        failureId,
        workspaceId: source.workspaceId,
        sourceModel: `${source.provider}/${model}`,
        sourceRequestId,
      });
    },
  };
}

interface RunOwnerInput {
  options: OwnerOptions;
  source: QuotaRecoverySource;
  ownerId: string;
  pluginId: string;
  failureId: string;
  workspaceId: string;
  sourceModel: string;
  scope: "coworker" | "factory";
  sourceRequestId?: string;
}
function createRunOwner({
  options,
  source,
  ownerId,
  pluginId,
  failureId,
  workspaceId,
  sourceModel,
  scope,
  sourceRequestId,
}: RunOwnerInput): QuotaRecoveryOwner {
  const issued = options.authorities.issue(`plugin:${pluginId}`);
  let active = true;
  let revision: string | null = null;
  let targetModel: string | undefined;
  let sourcePreparation = false,
    sourcePaused = false;
  let sourceControl: FactoryRecoverySourceControl | undefined;
  let continuationRequestId: string | undefined;
  const unsubscribe = options.plugins.subscribe((changed) => {
    if (changed === pluginId) {
      active = false;
      issued.revoke();
    }
  });
  const base = {
    scope,
    ownerId,
    agentId: source.id,
    failureId,
    workspaceId,
    cwd: source.cwd,
    sourceModel,
    sourceRequestId,
    systemPromptSha256: createHash("sha256")
      .update(source.config.systemPrompt ?? "")
      .digest("hex"),
    nativeGoalTransferV1: true as const,
  };
  const call = async (input: AgentRecoveryOwnerRequest): Promise<AgentRecoveryOwnerReply> => {
    if (!active)
      return {
        kind: "blocked",
        reason: "owner_not_checked",
        message: "The run owner changed or stopped before recovery was admitted.",
      };
    const raw = await withTimeout({
      promise: options.plugins.invokePluginRpc(pluginId, AGENT_RECOVERY_OWNER_RPC, input),
      timeoutMs: 10_000,
      label: "quota recovery owner",
    });
    if (!active)
      return {
        kind: "blocked",
        reason: "owner_not_checked",
        message: "The run owner changed while recovery was being checked.",
      };
    return AgentRecoveryOwnerReplySchema.parse(raw);
  };
  return {
    authorization: { ownerId, pluginId, authority: issued.authority },
    async inspect() {
      const reply = await call({ ...base, operation: "inspect" });
      if (reply.kind === "recorded") throw new Error("Run owner did not return recovery readiness");
      if (reply.kind === "ready") {
        if (revision !== null && revision !== reply.revision)
          return {
            kind: "blocked",
            reason: "canceled",
            message: "Newer run activity replaced recovery admission.",
          };
        revision = reply.revision;
        if (sourcePreparation && reply.sourcePreparationV1 !== true)
          return {
            kind: "blocked",
            reason: "owner_not_checked",
            message: "The source journal preparation capability changed.",
          };
        sourcePreparation = reply.sourcePreparationV1 === true;
      }
      return reply;
    },
    async admit(binding, requestId) {
      if (revision === null) return false;
      if (sourcePreparation && (!sourceControl || !sourcePaused)) return false;
      targetModel = `${binding.provider}/${binding.model}`;
      const reply = await call({ ...base, operation: "admit", revision, targetModel, requestId });
      if (reply.kind === "ready") continuationRequestId = requestId;
      return reply.kind === "ready";
    },
    async prepareSource(binding, recoveryRevision) {
      if (revision === null || !sourcePreparation || scope !== "factory") return null;
      targetModel = `${binding.provider}/${binding.model}`;
      const reply = await call({
        ...base,
        operation: "prepare_source",
        revision,
        targetModel,
        recoveryRevision,
      });
      if (
        reply.kind !== "ready" ||
        reply.revision !== revision ||
        !reply.sourceControl ||
        reply.sourceControl.recoveryRevision !== recoveryRevision
      )
        return null;
      sourceControl = reply.sourceControl;
      return sourceControl;
    },
    async sourcePaused(state) {
      if (
        !sourceControl ||
        revision === null ||
        !targetModel ||
        state.status !== "paused" ||
        state.goalId !== sourceControl.goalId ||
        state.generation !== sourceControl.generation ||
        state.sessionId !== sourceControl.sessionId ||
        state.revision !== sourceControl.expectedRevision + 1
      )
        return false;
      const reply = await call({
        ...base,
        operation: "source_paused",
        revision,
        targetModel,
        control: sourceControl,
        pausedRevision: state.revision,
      });
      sourcePaused = reply.kind === "recorded";
      return sourcePaused;
    },
    async verify(binding, requestId) {
      if (revision === null) return false;
      const reply = await call({
        ...base,
        operation: "verify",
        revision,
        targetModel: `${binding.provider}/${binding.model}`,
        requestId,
      });
      return reply.kind === "ready";
    },
    async settle(result, canceled) {
      if (result.kind === "not_quota") return;
      const healed = result.kind === "healed";
      let reason: string | undefined;
      if (canceled) reason = "canceled";
      else if (!healed) reason = result.reason;
      let outcome: "healed" | "blocked" | "uncertain" = "blocked";
      if (healed) outcome = "healed";
      else if (
        result.reason === "continuation_unconfirmed" ||
        result.reason === "cleanup_unconfirmed"
      )
        outcome = "uncertain";
      const constraint = RecoveryConstraintBlockSchema.safeParse(reason);
      let message = `Recovery ${reason}. The conversation and partial files are retained.`;
      if (constraint.success) message = recoveryConstraintMessages[constraint.data];
      if (healed) message = `Continued with ${targetModel}.`;
      if (
        healed &&
        sourcePreparation &&
        (!sourceControl || !sourcePaused || !continuationRequestId || !targetModel)
      )
        throw new Error("The managed source retirement receipt is incomplete");
      const sourceRetirement =
        healed && sourceControl
          ? {
              sourceStopped: true as const,
              sourceSessionId: sourceControl.sessionId,
              sourceGoalRevision: sourceControl.expectedRevision + 1,
              agentId: source.id,
              targetBinding: targetModel!,
              providerGeneration: sourceControl.generation + 1,
              requestId: continuationRequestId!,
            }
          : undefined;
      const reply = await call({
        ...base,
        operation: "settle",
        outcome,
        targetModel,
        message,
        reason,
        ...(sourceRetirement ? { sourceRetirement } : {}),
      });
      if (reply.kind !== "recorded") throw new Error("Run recovery acknowledgement not recorded");
    },
    release() {
      active = false;
      unsubscribe();
      issued.revoke();
    },
  };
}
