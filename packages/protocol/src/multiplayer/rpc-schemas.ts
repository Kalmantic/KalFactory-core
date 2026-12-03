import { z } from "zod";

/**
 * Multiplayer slice 1: who is connected to this computer.
 *
 * Gated on `server_info.features.multiplayer`. All shapes are new message
 * types, so an older peer never sees them; informational response fields
 * stay optional so a later daemon can stop sending one without breaking
 * this client. Open sets (client type, device type, transport) are strings,
 * not enums, so a new value never fails an older parser.
 */

export const MultiplayerErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
});

export const VerifiedPersonIdentitySchema = z.object({
  uid: z.string(),
  email: z.string().nullable().optional(),
  emailVerified: z.boolean().optional(),
});

export const PersonSchema = z.object({
  sessionId: z.string(),
  /** Hello `clientType`: `mobile`, `browser`, `cli`, `mcp`. */
  clientType: z.string().optional(),
  /** Heartbeat `deviceType`: `web` or `mobile`; null before the first heartbeat. */
  deviceType: z.string().nullable().optional(),
  /** `direct` or `relay`. */
  transport: z.string().optional(),
  /** Connected from this computer (loopback or local socket). */
  local: z.boolean().optional(),
  connectedAt: z.string().optional(),
  focusedAgentId: z.string().nullable().optional(),
  identity: VerifiedPersonIdentitySchema.nullable().optional(),
  isOwner: z.boolean().optional(),
  isYou: z.boolean().optional(),
  canSteer: z.boolean().optional(),
  steeringStatus: z.string().optional(),
});

export const BlockedPersonSchema = z.object({
  id: z.string(),
  clientId: z.string().optional(),
  uid: z.string().optional(),
  email: z.string().nullable().optional(),
  blockedAt: z.string().optional(),
});

export const DaemonOwnerSetRequestSchema = z.object({
  type: z.literal("daemon.owner.set.request"),
  requestId: z.string(),
  owner: z
    .object({
      uid: z.string().min(1),
      email: z.string().nullable(),
    })
    .nullable(),
});

export const DaemonIdentityPresentRequestSchema = z.object({
  type: z.literal("daemon.identity.present.request"),
  requestId: z.string(),
  idToken: z.string().min(1).nullable(),
});

export const DaemonPeopleListRequestSchema = z.object({
  type: z.literal("daemon.people.list.request"),
  requestId: z.string(),
});

export const DaemonPeopleRemoveRequestSchema = z.object({
  type: z.literal("daemon.people.remove.request"),
  requestId: z.string(),
  sessionId: z.string().min(1),
  block: z.boolean().optional(),
});

export const DaemonPeopleUnblockRequestSchema = z.object({
  type: z.literal("daemon.people.unblock.request"),
  requestId: z.string(),
  blockId: z.string().min(1),
});

function resultResponse<const Type extends string>(type: Type) {
  return z.object({
    type: z.literal(type),
    payload: z
      .object({
        requestId: z.string(),
        ok: z.boolean(),
        error: MultiplayerErrorSchema.nullable().optional(),
      })
      .passthrough(),
  });
}

export const DaemonOwnerSetResponseSchema = resultResponse("daemon.owner.set.response");
export const DaemonPeopleRemoveResponseSchema = resultResponse("daemon.people.remove.response");
export const DaemonPeopleUnblockResponseSchema = resultResponse("daemon.people.unblock.response");

export const DaemonIdentityPresentResponseSchema = z.object({
  type: z.literal("daemon.identity.present.response"),
  payload: z
    .object({
      requestId: z.string(),
      ok: z.boolean(),
      identity: VerifiedPersonIdentitySchema.nullable().optional(),
      error: MultiplayerErrorSchema.nullable().optional(),
    })
    .passthrough(),
});

export const DaemonPeopleListResponseSchema = z.object({
  type: z.literal("daemon.people.list.response"),
  payload: z
    .object({
      requestId: z.string(),
      people: z.array(PersonSchema),
      blocked: z.array(BlockedPersonSchema).optional(),
      /** The caller may remove people and unblock them. */
      canManage: z.boolean().optional(),
      /** This computer has a desktop owner. */
      hasOwner: z.boolean().optional(),
    })
    .passthrough(),
});

/** Push: the people list changed. Clients that show it fetch it again. */
export const DaemonPeopleChangedSchema = z.object({
  type: z.literal("daemon.people.changed"),
  payload: z.object({}).passthrough(),
});

/**
 * Push to a removed session, sent just before its sockets close with 4403.
 * The relay does not forward the daemon's close code, so this in-band notice
 * is what makes removal terminal for relay clients.
 */
export const DaemonPeopleRemovedSchema = z.object({
  type: z.literal("daemon.people.removed"),
  payload: z
    .object({
      blocked: z.boolean().optional(),
    })
    .passthrough(),
});

export type Person = z.infer<typeof PersonSchema>;
export type BlockedPerson = z.infer<typeof BlockedPersonSchema>;
export type VerifiedPersonIdentity = z.infer<typeof VerifiedPersonIdentitySchema>;
export type MultiplayerError = z.infer<typeof MultiplayerErrorSchema>;
export type DaemonPeopleListPayload = z.infer<typeof DaemonPeopleListResponseSchema>["payload"];
/** The people list without its correlation id or passthrough keys. */
export interface PeopleListSnapshot {
  people: Person[];
  blocked: BlockedPerson[];
  canManage: boolean;
  hasOwner: boolean;
}

/** WebSocket close code: the owner removed this session. Clients must not reconnect. */
export const WS_CLOSE_REMOVED_BY_HOST = 4403;
