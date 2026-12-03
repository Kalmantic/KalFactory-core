import { z } from "zod";
import type { ProviderOptions } from "@openkals/protocol/agent-types";

const goalIdentity = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value.trim().length > 0 && !value.includes("\0"));
const goalCommon = {
  version: z.literal(1),
  goalId: goalIdentity,
  generation: z.number().int().nonnegative(),
  objective: z
    .string()
    .min(1)
    .max(262_144)
    .refine((value) => value.trim().length > 0),
  objectiveDigest: z.string().regex(/^[0-9a-f]{64}$/),
};

/** A Factory-owned goal. The exact objective is never inferred from prompt text. */
export const PiFactorySessionGoalSchema = z.discriminatedUnion("scope", [
  z
    .object({
      ...goalCommon,
      scope: z.literal("station"),
      factoryId: goalIdentity,
      stationId: goalIdentity,
    })
    .strict(),
  z.object({ ...goalCommon, scope: z.literal("intake"), intakeId: goalIdentity }).strict(),
  z.object({ ...goalCommon, scope: z.literal("governor"), factoryId: goalIdentity }).strict(),
]);
export type PiFactorySessionGoal = z.infer<typeof PiFactorySessionGoalSchema>;

/** Per-agent execution policy. This never changes Pi's user configuration. */
export const PiProviderOptionsSchema = z
  .object({
    factoryManagedGoalContext: z.boolean().optional(),
    factorySessionGoal: PiFactorySessionGoalSchema.optional(),
    factorySessionAttempt: z
      .object({ version: z.literal(1), attemptId: goalIdentity })
      .strict()
      .optional(),
    /** Stamped and authorized by the daemon, never trusted by the provider alone. */
    factoryGoalOwner: z.string().min(1).max(256).optional(),
  })
  .strict() satisfies z.ZodType<ProviderOptions>;
