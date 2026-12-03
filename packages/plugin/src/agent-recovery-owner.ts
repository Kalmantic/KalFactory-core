import { z } from "zod";
import {
  RecoveryConstraintsSchema,
  RecoveryConstraintBlockSchema,
  RecoveryTargetEnforcementSchema,
} from "./agent-recovery-constraints.js";

export const AGENT_RECOVERY_OWNER_RPC = "agent.recovery.owner.v1";
export const AGENT_RECOVERY_OWNER_LABELS = {
  scope: "openkals.recovery.scope",
  ownerId: "openkals.recovery.owner-id",
  pluginId: "openkals.recovery.plugin-id",
} as const;

const identity = z.string().min(1).max(256);
const counter = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const FactoryRecoverySourceControlSchema = z
  .object({
    goalId: identity,
    generation: counter,
    sessionId: identity,
    expectedRevision: counter,
    commandId: identity,
    recoveryRevision: identity,
  })
  .strict();
export const FactoryRecoverySourceRetirementSchema = z
  .object({
    sourceStopped: z.literal(true),
    sourceSessionId: identity,
    sourceGoalRevision: counter,
    agentId: identity,
    targetBinding: z.string().min(1).max(1024),
    providerGeneration: counter,
    requestId: identity,
  })
  .strict();
export type FactoryRecoverySourceControl = z.infer<typeof FactoryRecoverySourceControlSchema>;
export type FactoryRecoverySourceRetirement = z.infer<typeof FactoryRecoverySourceRetirementSchema>;

const source = z.object({
  scope: z.enum(["coworker", "factory"]),
  ownerId: z.string().min(1).max(256),
  agentId: z.string().min(1).max(256),
  failureId: z.string().min(1).max(256),
  sourceModel: z.string().min(1).max(1024),
  sourceRequestId: z.string().min(1).max(1024).optional(),
  workspaceId: z.string().min(1).max(256),
  cwd: z.string().min(1).max(4096),
  systemPromptSha256: z.string().regex(/^[a-f0-9]{64}$/),
  // COMPAT(nativeGoalRecovery): added in v2.6.27; remove after 2027-05-20 when the host floor includes goal restoration.
  nativeGoalTransferV1: z.literal(true).optional(),
});

/** Trusted daemon-to-owner admission. A UI caller cannot authorize automatic work. */
export const AgentRecoveryOwnerRequestSchema = z.discriminatedUnion("operation", [
  source.extend({ operation: z.literal("inspect") }).strict(),
  source
    .extend({
      operation: z.literal("prepare_source"),
      revision: identity,
      targetModel: z.string().min(1).max(1024),
      recoveryRevision: identity,
    })
    .strict(),
  source
    .extend({
      operation: z.literal("source_paused"),
      revision: identity,
      targetModel: z.string().min(1).max(1024),
      control: FactoryRecoverySourceControlSchema,
      pausedRevision: counter,
    })
    .strict(),
  source
    .extend({
      operation: z.literal("admit"),
      revision: z.string().min(1).max(256),
      targetModel: z.string().min(1).max(1024),
      requestId: z.string().min(1).max(256),
    })
    .strict(),
  source
    .extend({
      operation: z.literal("verify"),
      revision: z.string().min(1).max(256),
      targetModel: z.string().min(1).max(1024),
      requestId: z.string().min(1).max(256),
    })
    .strict(),
  source
    .extend({
      operation: z.literal("settle"),
      outcome: z.enum(["healed", "blocked", "uncertain"]),
      targetModel: z.string().min(1).max(1024).optional(),
      message: z.string().max(4000),
      reason: z.string().max(256).optional(),
      sourceRetirement: FactoryRecoverySourceRetirementSchema.optional(),
    })
    .strict(),
]);

export const AgentRecoveryOwnerReplySchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("ready"),
      revision: z.string().min(1).max(256),
      /** Null permits every host-eligible binding; Factory owners supply their independent-review pool. */
      allowedModels: z.array(z.string().min(1).max(1024)).max(500).nullable(),
      constraints: RecoveryConstraintsSchema.optional(),
      enforcements: z.array(RecoveryTargetEnforcementSchema).max(500).optional(),
      nativeGoal: z
        .object({ objective: z.string().min(1).max(32_000) })
        .strict()
        .optional(),
      sourcePreparationV1: z.literal(true).optional(),
      sourceControl: FactoryRecoverySourceControlSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("blocked"),
      reason: z.enum([
        ...RecoveryConstraintBlockSchema.options,
        "paused",
        "canceled",
        "archived",
        "cleanup_unconfirmed",
        "context_not_recorded",
        "owner_not_checked",
      ]),
      message: z.string().min(1).max(4000),
    })
    .strict(),
  z.object({ kind: z.literal("recorded") }).strict(),
]);

export type AgentRecoveryOwnerRequest = z.infer<typeof AgentRecoveryOwnerRequestSchema>;
export type AgentRecoveryOwnerReply = z.infer<typeof AgentRecoveryOwnerReplySchema>;
