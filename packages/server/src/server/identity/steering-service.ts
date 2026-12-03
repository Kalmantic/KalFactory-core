import type { SteeringAccess, SteeringSnapshot } from "@openkals/protocol/multiplayer/steering";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
import type { PeopleConnection, PeopleRequestContext } from "./people-service.js";
import { PeopleStore, SteeringPolicyConflictError } from "./people-store.js";
import type { VerifiedIdentity } from "./firebase-id-token.js";

function approvedIdentityEmail(identity: VerifiedIdentity | null): string | null {
  if (!identity?.emailVerified) return null;
  return identity.email?.toLowerCase() ?? null;
}

export const STEERING_RPC_TYPES = [
  "daemon.steering.get.request",
  "daemon.steering.set.request",
  "daemon.steering.decide.request",
] as const;
type SteeringRequest = Extract<
  SessionInboundMessage,
  { type: (typeof STEERING_RPC_TYPES)[number] }
>;
interface SessionDecision {
  identityKey: string;
  decision: "allow" | "block";
}

export class SteeringService {
  private readonly decisions = new Map<string, SessionDecision>();
  constructor(
    private readonly store: PeopleStore,
    private readonly nowSeconds: () => number,
  ) {}

  private freshIdentity(connection: PeopleConnection) {
    const identity = connection.identity;
    return identity && identity.expiresAt > this.nowSeconds() ? identity : null;
  }

  canManage(connection: PeopleConnection): boolean {
    if (connection.trustedLocalDesktop) return true;
    const owner = this.store.getOwner();
    return owner !== null && this.freshIdentity(connection)?.uid === owner.uid;
  }

  access(connection: PeopleConnection): SteeringAccess {
    if (connection.trustedLocalDesktop) return { canSteer: true, status: "owner" };
    const owner = this.store.getOwner();
    if (!owner) return { canSteer: true, status: "unmanaged" };
    const identity = this.freshIdentity(connection);
    if (identity?.uid === owner.uid) return { canSteer: true, status: "owner" };
    const policy = this.store.getSteeringPolicy();
    const identityKey = identity ? `uid:${identity.uid}` : "device";
    const decision = this.decisions.get(connection.sessionId);
    const sessionDecision = decision?.identityKey === identityKey ? decision.decision : null;
    const deniedAccount = identity !== null && policy.deniedUids.includes(identity.uid);
    if (sessionDecision === "block") return { canSteer: false, status: "viewer" };
    if (sessionDecision === "allow") return { canSteer: true, status: "approved" };
    if (connection.identity && !identity) return { canSteer: false, status: "identity_expired" };
    const email = approvedIdentityEmail(identity);
    const approvedEmail = email !== null && policy.allow.includes(email);
    if (approvedEmail) return { canSteer: true, status: "approved" };
    if (deniedAccount) return { canSteer: false, status: "viewer" };
    return { canSteer: false, status: policy.others === "ask" ? "pending" : "viewer" };
  }

  forgetSession(sessionId: string): void {
    this.decisions.delete(sessionId);
  }
  clearDecisions(): void {
    this.decisions.clear();
  }

  snapshot(context: PeopleRequestContext): SteeringSnapshot {
    const state = this.store.getSteeringPolicy();
    const canManage = this.canManage(context.caller);
    const owner = this.store.getOwner();
    const pending = canManage
      ? context.listConnections().filter((person) => this.access(person).status === "pending")
      : [];
    return {
      policy: { allow: state.allow, others: state.others },
      revision: state.revision,
      owner: owner ? { uid: owner.uid, email: owner.email } : null,
      canManage,
      access: this.access(context.caller),
      pending: pending.map((person) => {
        const identity = this.freshIdentity(person);
        return {
          sessionId: person.sessionId,
          clientType: person.clientType ?? undefined,
          deviceType: person.deviceType,
          transport: person.transport,
          local: person.local,
          identity: identity
            ? { uid: identity.uid, email: identity.email, emailVerified: identity.emailVerified }
            : null,
          isOwner: false,
          isYou: person.sessionId === context.caller.sessionId,
        };
      }),
    };
  }

  async handle(
    message: SteeringRequest,
    context: PeopleRequestContext,
  ): Promise<SessionOutboundMessage> {
    if (message.type === "daemon.steering.get.request")
      return {
        type: "daemon.steering.get.response",
        payload: { requestId: message.requestId, ...this.snapshot(context) },
      };
    const respond = (error: { code: string; message: string } | null): SessionOutboundMessage => ({
      type:
        message.type === "daemon.steering.set.request"
          ? "daemon.steering.set.response"
          : "daemon.steering.decide.response",
      payload: {
        requestId: message.requestId,
        ok: error === null,
        error,
        revision: this.store.getSteeringPolicy().revision,
      },
    });
    if (!this.canManage(context.caller))
      return respond({ code: "not_owner", message: "Only the owner can change who may steer" });
    try {
      if (message.type === "daemon.steering.set.request") {
        const ownerEmail = this.store.getOwner()?.email?.toLowerCase();
        const allow = message.policy.allow.filter((email) => email.toLowerCase() !== ownerEmail);
        const previous = this.store.getSteeringPolicy().revision;
        const saved = await this.store.setSteeringPolicy({
          ...message.policy,
          allow,
          expectedRevision: message.expectedRevision,
        });
        if (saved.revision !== previous) this.clearDecisions();
      } else {
        const target = context
          .listConnections()
          .find((person) => person.sessionId === message.sessionId);
        if (!target)
          return respond({ code: "not_found", message: "That person is no longer connected" });
        const owner = this.store.getOwner();
        const targetIsOwner = owner !== null && target.identity?.uid === owner.uid;
        if (target.trustedLocalDesktop || targetIsOwner)
          return respond({
            code: "cannot_edit_owner",
            message: "The owner always has steering access",
          });
        await this.decide(target, message.decision, owner?.uid ?? null);
      }
    } catch (error) {
      if (error instanceof SteeringPolicyConflictError)
        return respond({ code: error.code, message: error.message });
      throw error;
    }
    context.notifyChanged();
    return respond(null);
  }

  private async decide(
    target: PeopleConnection,
    decision: "allow" | "block",
    expectedOwnerUid: string | null,
  ): Promise<void> {
    const identity = this.freshIdentity(target);
    if (identity && decision === "block")
      await this.store.blockSteeringAccount({
        uid: identity.uid,
        email: approvedIdentityEmail(identity),
        expectedOwnerUid,
      });
    const email = approvedIdentityEmail(identity);
    if (decision === "allow" && identity && email !== null)
      await this.store.allowSteeringAccount({ uid: identity.uid, email, expectedOwnerUid });
    const identityKey = identity ? `uid:${identity.uid}` : "device";
    this.decisions.set(target.sessionId, { identityKey, decision });
  }
}
