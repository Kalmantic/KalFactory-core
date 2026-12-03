import { z } from "zod";

const Identity = z.string().min(1).max(1024);
const Counter = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const Owner = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("coworker"), pluginId: Identity, ownerId: Identity }).strict(),
  z
    .object({
      kind: z.literal("factory"),
      pluginId: Identity,
      ownerId: Identity,
      factoryId: Identity,
      stationId: Identity,
    })
    .strict(),
]);

/** Historical lifecycle evidence. It grants no authority to dispatch or resume work. */
export const AgentRecoveryHandoffReceiptSchema = z
  .object({
    version: z.literal(1),
    agentId: Identity,
    requestId: Identity,
    scopeKey: Identity,
    taskId: Identity,
    failureId: Identity,
    cwd: z.string().min(1).max(4096),
    workspaceId: Identity.optional(),
    owner: Owner.optional(),
    source: z
      .object({
        binding: Identity,
        nativeProvider: Identity,
        nativeSessionId: Identity,
        requestId: Identity.optional(),
        turnId: Identity.optional(),
        generation: Counter.optional(),
        nativeIntegrationPolicy: z.literal("explicit-only").optional(),
        stopped: z.literal(true),
        factoryGoal: z
          .object({
            goalId: Identity,
            generation: Counter,
            pausedRevision: Counter,
            pauseCommandId: Identity,
          })
          .strict()
          .optional(),
      })
      .strict(),
    target: z
      .object({
        binding: Identity,
        nativeProvider: Identity,
        nativeSessionId: Identity,
        turnId: Identity,
        generation: Counter.optional(),
        independenceClass: Identity.optional(),
        acknowledged: z.literal(true),
        nativeIntegrationPolicy: z.literal("explicit-only").optional(),
      })
      .strict(),
    goal: z
      .object({
        id: Identity,
        revision: Identity,
        objectiveDigest: z.string().regex(/^[a-f0-9]{64}$/),
        tokenBudget: Counter.nullable(),
        tokensUsed: Counter,
        timeUsedSeconds: Counter,
        nativeTokenBudget: Counter.nullable(),
      })
      .strict()
      .optional(),
    remaining: z
      .object({
        tokens: Counter.nullable(),
        spendMicros: Counter.nullable(),
        attempts: Counter.nullable(),
        deadlineAt: Counter.nullable(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type AgentRecoveryHandoffReceipt = z.infer<typeof AgentRecoveryHandoffReceiptSchema>;
export const AgentRecoveryHandoffEvidenceSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("recorded"),
      receipts: z.array(AgentRecoveryHandoffReceiptSchema).min(1).max(256),
    })
    .strict(),
  z
    .object({
      kind: z.literal("not_recorded"),
      reason: z.enum(["missing_receipt", "invalid_chain"]),
    })
    .strict(),
]);
export type AgentRecoveryHandoffEvidence = z.infer<typeof AgentRecoveryHandoffEvidenceSchema>;

/** The exact acknowledged continuation turn, separate from startup and product acceptance. */
export const AgentRecoveryTurnResultSchema = z
  .object({
    version: z.literal(1),
    agentId: Identity,
    requestId: Identity,
    nativeProvider: Identity,
    nativeSessionId: Identity,
    turnId: Identity,
    outcome: z.enum(["completed", "failed", "canceled"]),
    resultText: z
      .string()
      .max(1024 * 1024)
      .nullable(),
    error: z
      .string()
      .max(1024 * 1024)
      .nullable(),
  })
  .strict();
export type AgentRecoveryTurnResult = z.infer<typeof AgentRecoveryTurnResultSchema>;
export const AgentRecoveryTurnResultEvidenceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("recorded"), receipt: AgentRecoveryTurnResultSchema }).strict(),
  z
    .object({
      kind: z.literal("not_recorded"),
      reason: z.enum(["missing_receipt", "invalid_receipt"]),
    })
    .strict(),
]);
export type AgentRecoveryTurnResultEvidence = z.infer<typeof AgentRecoveryTurnResultEvidenceSchema>;

export const AgentRecoveryRetainedTurnEvidenceSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("retained"),
      receipt: AgentRecoveryTurnResultSchema,
      observedAt: Counter,
      binding: Identity,
      generation: Counter.optional(),
      independenceClass: Identity.optional(),
      cwd: z.string().min(1).max(4096),
      workspaceId: Identity.optional(),
      goal: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("none") }).strict(),
        z
          .object({
            kind: z.literal("completed"),
            id: Identity,
            revision: Identity,
            objectiveDigest: z.string().regex(/^[a-f0-9]{64}$/),
            tokenBudget: Counter.nullable(),
            tokensUsed: Counter,
            timeUsedSeconds: Counter,
          })
          .strict(),
      ]),
    })
    .strict(),
  z
    .object({
      kind: z.literal("not_recorded"),
      reason: z.enum([
        "missing_receipt",
        "invalid_receipt",
        "owner_not_recorded",
        "ownership_changed",
        "runtime_unconfirmed",
        "goal_not_completed",
        "result_not_completed",
      ]),
    })
    .strict(),
]);
export type AgentRecoveryRetainedTurnEvidence = z.infer<
  typeof AgentRecoveryRetainedTurnEvidenceSchema
>;

const RetainedTurn = AgentRecoveryRetainedTurnEvidenceSchema.options[0];
export const AgentRecoveryGoalSettlementEvidenceSchema = z.discriminatedUnion("kind", [
  RetainedTurn.omit({ kind: true, goal: true })
    .extend({
      kind: z.literal("settlement_pending"),
      fence: z.string().regex(/^[a-f0-9]{64}$/),
      goal: RetainedTurn.shape.goal.options[1].extend({ kind: z.literal("paused") }).strict(),
    })
    .strict(),
  AgentRecoveryRetainedTurnEvidenceSchema.options[1],
]);
export type AgentRecoveryGoalSettlementEvidence = z.infer<
  typeof AgentRecoveryGoalSettlementEvidenceSchema
>;
