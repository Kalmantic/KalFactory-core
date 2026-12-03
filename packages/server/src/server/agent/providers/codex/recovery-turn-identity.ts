import { z } from "zod";

/** A harness turn label cannot identify a turn in a native rollout after restart. */
export const CodexRecoveryTurnSchema = z
  .object({
    version: z.literal(1),
    requestId: z.string().min(1),
    threadId: z.string().min(1),
    turnId: z.string().min(1),
    nativeTurnId: z.string().min(1),
    closedAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  })
  .strict();
export type CodexRecoveryTurn = z.infer<typeof CodexRecoveryTurnSchema>;
