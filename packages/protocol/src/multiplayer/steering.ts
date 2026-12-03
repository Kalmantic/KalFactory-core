import { z } from "zod";
import {
  MultiplayerErrorSchema,
  PersonSchema,
  VerifiedPersonIdentitySchema,
} from "./rpc-schemas.js";

export const SteeringPolicySchema = z.object({
  allow: z.array(z.email()).max(100),
  others: z.enum(["ask", "block"]),
});

export const SteeringAccessSchema = z.object({
  canSteer: z.boolean(),
  status: z.string(),
});

export const SteeringSnapshotSchema = z.object({
  policy: SteeringPolicySchema,
  revision: z.string(),
  owner: VerifiedPersonIdentitySchema.nullable(),
  canManage: z.boolean(),
  access: SteeringAccessSchema,
  pending: z.array(PersonSchema),
});

export const DaemonSteeringGetRequestSchema = z.object({
  type: z.literal("daemon.steering.get.request"),
  requestId: z.string(),
});
export const DaemonSteeringSetRequestSchema = z.object({
  type: z.literal("daemon.steering.set.request"),
  requestId: z.string(),
  expectedRevision: z.string(),
  policy: SteeringPolicySchema,
});
export const DaemonSteeringDecideRequestSchema = z.object({
  type: z.literal("daemon.steering.decide.request"),
  requestId: z.string(),
  sessionId: z.string(),
  decision: z.enum(["allow", "block"]),
});

export const DaemonSteeringGetResponseSchema = z.object({
  type: z.literal("daemon.steering.get.response"),
  payload: SteeringSnapshotSchema.extend({ requestId: z.string() }),
});

function resultResponse<const Type extends string>(type: Type) {
  return z.object({
    type: z.literal(type),
    payload: z.object({
      requestId: z.string(),
      ok: z.boolean(),
      revision: z.string(),
      error: MultiplayerErrorSchema.nullable(),
    }),
  });
}

export const DaemonSteeringSetResponseSchema = resultResponse("daemon.steering.set.response");
export const DaemonSteeringDecideResponseSchema = resultResponse("daemon.steering.decide.response");

export type SteeringPolicy = z.infer<typeof SteeringPolicySchema>;
export type SteeringAccess = z.infer<typeof SteeringAccessSchema>;
export type SteeringSnapshot = z.infer<typeof SteeringSnapshotSchema>;
