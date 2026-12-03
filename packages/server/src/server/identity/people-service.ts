import type pino from "pino";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
import type { BlockedRecord, PeopleStore } from "./people-store.js";
import { SteeringService, STEERING_RPC_TYPES } from "./steering-service.js";
import type { SteeringAccess } from "@openkals/protocol/multiplayer/steering";
import {
  IdTokenVerificationError,
  type FirebaseIdTokenVerifier,
  type VerifiedIdentity,
} from "./firebase-id-token.js";

export const PEOPLE_RPC_TYPES = [
  "daemon.owner.set.request",
  "daemon.identity.present.request",
  "daemon.people.list.request",
  "daemon.people.remove.request",
  "daemon.people.unblock.request",
  ...STEERING_RPC_TYPES,
] as const;

export type PeopleRpcType = (typeof PEOPLE_RPC_TYPES)[number];
export type PeopleRequest = Extract<SessionInboundMessage, { type: PeopleRpcType }>;

export function isPeopleRequest(message: SessionInboundMessage): message is PeopleRequest {
  return (PEOPLE_RPC_TYPES as readonly string[]).includes(message.type);
}

/** One live session as the people list sees it. */
export interface PeopleConnection {
  sessionId: string;
  clientId: string;
  clientType: string | null;
  transport: "direct" | "relay";
  /** Connected over loopback or the local socket, not through a proxy. */
  local: boolean;
  /**
   * The desktop's own local session: a desktop-managed daemon, a direct
   * loopback or local-socket connection with no browser Origin and no proxy
   * forwarding headers, and not a plugin. Only such a session may set the
   * owner, and it may manage people without presenting a token.
   */
  trustedLocalDesktop: boolean;
  connectedAt: Date;
  deviceType: string | null;
  focusedAgentId: string | null;
  identity: VerifiedIdentity | null;
}

export interface PeopleRequestContext {
  caller: PeopleConnection;
  /** Every live trusted session, the caller included. Not plugin or Hub sessions. */
  listConnections(): PeopleConnection[];
  bindIdentity(identity: VerifiedIdentity | null): void;
  canBindIdentity(): boolean;
  /** Closes the caller's session as removed; used when a blocked person presents. */
  rejectCaller(): Promise<void>;
  removeSession(sessionId: string, options: { blocked: boolean }): Promise<boolean>;
  notifyChanged(): void;
}

type ResultType =
  | "daemon.owner.set.response"
  | "daemon.people.remove.response"
  | "daemon.people.unblock.response";

/**
 * Owner, identity, people list, remove and block. Owns the rules; the
 * WebSocket server owns the sockets and calls in through a context.
 */
export class PeopleService {
  private readonly store: PeopleStore;
  private readonly verifier: FirebaseIdTokenVerifier | null;
  private readonly logger: pino.Logger;
  private readonly steering: SteeringService;

  constructor(input: {
    store: PeopleStore;
    verifier: FirebaseIdTokenVerifier | null;
    logger: pino.Logger;
    nowSeconds?: () => number;
  }) {
    this.store = input.store;
    this.verifier = input.verifier;
    this.logger = input.logger.child({ module: "people" });
    this.steering = new SteeringService(input.store, input.nowSeconds ?? (() => Date.now() / 1000));
  }

  isClientBlocked(clientId: string): boolean {
    return this.store.isBlocked({ clientId });
  }

  hasOwner(): boolean {
    return this.store.getOwner() !== null;
  }

  isOwner(connection: Pick<PeopleConnection, "identity">): boolean {
    const owner = this.store.getOwner();
    return owner !== null && connection.identity?.uid === owner.uid;
  }

  canManage(connection: PeopleConnection): boolean {
    return this.steering.canManage(connection);
  }

  getSteeringAccess(connection: PeopleConnection): SteeringAccess {
    return this.steering.access(connection);
  }

  forgetSessionSteering(sessionId: string): void {
    this.steering.forgetSession(sessionId);
  }

  async handle(
    message: PeopleRequest,
    context: PeopleRequestContext,
  ): Promise<SessionOutboundMessage> {
    switch (message.type) {
      case "daemon.owner.set.request":
        return this.handleOwnerSet(message, context);
      case "daemon.identity.present.request":
        return this.handleIdentityPresent(message, context);
      case "daemon.people.list.request":
        return this.handleList(message, context);
      case "daemon.people.remove.request":
        return this.handleRemove(message, context);
      case "daemon.people.unblock.request":
        return this.handleUnblock(message, context);
      default:
        return this.steering.handle(message, context);
    }
  }

  private async handleOwnerSet(
    message: Extract<PeopleRequest, { type: "daemon.owner.set.request" }>,
    context: PeopleRequestContext,
  ): Promise<SessionOutboundMessage> {
    if (!context.caller.trustedLocalDesktop) {
      return result("daemon.owner.set.response", message.requestId, {
        code: "not_allowed",
        message: "Only the desktop app on this computer can set the owner",
      });
    }
    const changed = await this.store.setOwner(message.owner);
    if (changed) {
      this.steering.clearDecisions();
      this.logger.info({ hasOwner: message.owner !== null }, "Desktop owner changed");
      context.notifyChanged();
    }
    return result("daemon.owner.set.response", message.requestId, null);
  }

  private async handleIdentityPresent(
    message: Extract<PeopleRequest, { type: "daemon.identity.present.request" }>,
    context: PeopleRequestContext,
  ): Promise<SessionOutboundMessage> {
    const respond = (
      identity: VerifiedIdentity | null,
      error: { code: string; message: string } | null,
    ): SessionOutboundMessage => ({
      type: "daemon.identity.present.response",
      payload: {
        requestId: message.requestId,
        ok: error === null,
        identity: identity
          ? { uid: identity.uid, email: identity.email, emailVerified: identity.emailVerified }
          : null,
        error,
      },
    });
    if (message.idToken === null) {
      if (!context.canBindIdentity()) {
        return respond(null, { code: "identity_changed", message: "The session identity changed" });
      }
      context.bindIdentity(null);
      if (context.caller.identity) context.notifyChanged();
      return respond(null, null);
    }
    if (!this.verifier) {
      return respond(null, {
        code: "unsupported",
        message: "This computer has no Firebase project configured",
      });
    }
    let identity: VerifiedIdentity;
    try {
      identity = await this.verifier.verify(message.idToken);
    } catch (error) {
      const code =
        error instanceof IdTokenVerificationError && error.code === "keys_unavailable"
          ? "keys_unavailable"
          : "invalid_token";
      this.logger.warn(
        {
          sessionId: context.caller.sessionId,
          reason: error instanceof IdTokenVerificationError ? error.code : "unknown",
        },
        "Rejected identity token",
      );
      return respond(null, { code, message: "The sign-in token could not be verified" });
    }
    if (!context.canBindIdentity()) {
      return respond(null, { code: "identity_changed", message: "The session identity changed" });
    }
    if (this.store.isBlocked({ uid: identity.uid })) {
      await context.rejectCaller();
      return respond(null, { code: "blocked", message: "The owner blocked this account" });
    }
    context.bindIdentity(identity);
    context.notifyChanged();
    return respond(identity, null);
  }

  private handleList(
    message: Extract<PeopleRequest, { type: "daemon.people.list.request" }>,
    context: PeopleRequestContext,
  ): SessionOutboundMessage {
    const canManage = this.canManage(context.caller);
    return {
      type: "daemon.people.list.response",
      payload: {
        requestId: message.requestId,
        people: context.listConnections().map((connection) => ({
          sessionId: connection.sessionId,
          clientType: connection.clientType ?? undefined,
          deviceType: connection.deviceType,
          transport: connection.transport,
          local: connection.local,
          connectedAt: connection.connectedAt.toISOString(),
          focusedAgentId: connection.focusedAgentId,
          identity: connection.identity
            ? {
                uid: connection.identity.uid,
                email: connection.identity.email,
                emailVerified: connection.identity.emailVerified,
              }
            : null,
          isOwner: this.isOwner(connection),
          isYou: connection.sessionId === context.caller.sessionId,
          canSteer: this.getSteeringAccess(connection).canSteer,
          steeringStatus: this.getSteeringAccess(connection).status,
        })),
        // The block list names client ids and accounts; only a manager sees it.
        blocked: canManage ? this.store.listBlocked().map(toBlockedPerson) : [],
        canManage,
        hasOwner: this.store.getOwner() !== null,
      },
    };
  }

  private async handleRemove(
    message: Extract<PeopleRequest, { type: "daemon.people.remove.request" }>,
    context: PeopleRequestContext,
  ): Promise<SessionOutboundMessage> {
    const respond = (error: { code: string; message: string } | null) =>
      result("daemon.people.remove.response", message.requestId, error);
    if (!this.canManage(context.caller)) {
      return respond({ code: "not_owner", message: "Only the owner can remove people" });
    }
    if (message.sessionId === context.caller.sessionId) {
      return respond({ code: "cannot_remove_self", message: "You can't remove yourself" });
    }
    const target = context
      .listConnections()
      .find((connection) => connection.sessionId === message.sessionId);
    if (!target) {
      return respond({ code: "not_found", message: "That person is no longer connected" });
    }
    if (target.trustedLocalDesktop || this.isOwner(target)) {
      return respond({ code: "cannot_remove_owner", message: "The owner can't be removed" });
    }
    const blocked = message.block === true;
    if (blocked) {
      await this.store.block({
        clientId: target.clientId,
        ...(target.identity ? { uid: target.identity.uid, email: target.identity.email } : {}),
      });
    }
    await context.removeSession(target.sessionId, { blocked });
    this.logger.info(
      { removedSessionId: target.sessionId, blocked, byOwner: this.isOwner(context.caller) },
      "Removed a person from this computer",
    );
    context.notifyChanged();
    return respond(null);
  }

  private async handleUnblock(
    message: Extract<PeopleRequest, { type: "daemon.people.unblock.request" }>,
    context: PeopleRequestContext,
  ): Promise<SessionOutboundMessage> {
    if (!this.canManage(context.caller)) {
      return result("daemon.people.unblock.response", message.requestId, {
        code: "not_owner",
        message: "Only the owner can unblock people",
      });
    }
    const removed = await this.store.unblock(message.blockId);
    if (!removed) {
      return result("daemon.people.unblock.response", message.requestId, {
        code: "not_found",
        message: "That block no longer exists",
      });
    }
    context.notifyChanged();
    return result("daemon.people.unblock.response", message.requestId, null);
  }
}

function result(
  type: ResultType,
  requestId: string,
  error: { code: string; message: string } | null,
): SessionOutboundMessage {
  return { type, payload: { requestId, ok: error === null, error } };
}

function toBlockedPerson(entry: BlockedRecord) {
  return {
    id: entry.id,
    ...(entry.clientId ? { clientId: entry.clientId } : {}),
    ...(entry.uid ? { uid: entry.uid } : {}),
    ...(entry.email !== undefined ? { email: entry.email } : {}),
    blockedAt: entry.blockedAt,
  };
}
