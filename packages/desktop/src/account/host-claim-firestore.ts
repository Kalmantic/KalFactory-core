import { AccountHostClaimSchema } from "@openkals/protocol/account-host-claim";
import { openFactoryFirebasePublicConfiguration } from "./firebase-public-configuration.js";
import type { HostClaimPublisher } from "./host-claim-publisher.js";

export function createFirestoreHostClaimPublisher(input?: {
  fetch?: typeof globalThis.fetch;
  projectId?: string;
}): HostClaimPublisher {
  const fetchImpl = input?.fetch ?? globalThis.fetch;
  const projectId = input?.projectId ?? openFactoryFirebasePublicConfiguration.projectId;

  return {
    async publish({ uid, idToken, claim }) {
      const parsed = AccountHostClaimSchema.parse(claim);
      const relay: Record<string, unknown> = {
        endpoint: { stringValue: parsed.relay.endpoint },
      };
      if (parsed.relay.useTls !== undefined) {
        relay.useTls = { booleanValue: parsed.relay.useTls };
      }
      const fields: Record<string, unknown> = {
        v: { integerValue: "1" },
        serverId: { stringValue: parsed.serverId },
        daemonPublicKeyB64: { stringValue: parsed.daemonPublicKeyB64 },
        publishedAt: { stringValue: parsed.publishedAt },
        relay: { mapValue: { fields: relay } },
      };
      if (parsed.hostname) {
        fields.hostname = { stringValue: parsed.hostname };
      }
      const response = await fetchImpl(
        `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/users/${uid}/hosts/${encodeURIComponent(parsed.serverId)}`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${idToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ fields }),
          signal: AbortSignal.timeout(12_000),
        },
      );
      if (!response.ok) {
        throw new Error(`Host claim publish failed (${response.status})`);
      }
    },
  };
}
