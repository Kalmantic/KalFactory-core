import { z } from "zod";

export const FACTORY_TURN_MAX_BYTES = 1024 * 1024;
export const FACTORY_SESSION_RECEIPT_MAX_BYTES = 8 * 1024 * 1024;

export const FactoryTurnReceiptSchema = z
  .object({
    version: z.literal(1),
    dispatchId: z.string().min(1).max(256),
    goalId: z.string().min(1).max(256),
    generation: z.number().int().nonnegative(),
    turnId: z.string().min(1).max(256),
    outcome: z.enum(["completed", "failed", "canceled"]),
    resultText: z.string().max(FACTORY_TURN_MAX_BYTES).nullable(),
    error: z.string().max(FACTORY_TURN_MAX_BYTES).nullable(),
  })
  .strict();

export type FactoryTurnReceipt = z.infer<typeof FactoryTurnReceiptSchema>;
