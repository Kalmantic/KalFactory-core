import type { AgentMessageAuthor } from "@openkals/protocol/multiplayer/message-author";
import type { VerifiedIdentity } from "./firebase-id-token.js";

export function sessionMessageAuthor(input: {
  identity: VerifiedIdentity | null;
  clientId: string;
  isOwner: boolean;
  nowSeconds: number;
}): AgentMessageAuthor {
  const identity = input.identity;
  if (!identity || identity.expiresAt <= input.nowSeconds)
    return { kind: "device", clientId: input.clientId, label: "Unverified device" };
  return {
    kind: "person",
    uid: identity.uid,
    label: identity.email || identity.uid,
    ...(identity.email ? { email: identity.email } : {}),
    emailVerified: identity.emailVerified,
    isOwner: input.isOwner,
  };
}
