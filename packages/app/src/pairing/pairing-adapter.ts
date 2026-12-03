import {
  ConnectionOfferSchema,
  decodeOfferFragmentPayload,
  type ConnectionOffer,
} from "@openkals/protocol/connection-offer";
import { normalizeHostPort, shouldUseTlsForDefaultHostedRelay } from "@/utils/daemon-endpoints";
import { connectToDaemon } from "@/utils/test-daemon-connection";
import type { HostProfile, RelayHostConnection } from "@/types/host-connection";
import {
  PairingModelError,
  type PairingAdapter,
  type PairingProbeResult,
} from "./pairing-form-model";

const OFFER_MARKER = "#offer=";

export function createPairingAdapter(input: {
  getProfiles(): readonly HostProfile[];
  saveOffer(offer: ConnectionOffer, hostname: string | null): Promise<HostProfile>;
}): PairingAdapter {
  return {
    decode(rawOffer) {
      const encoded = offerFragment(rawOffer);
      try {
        return ConnectionOfferSchema.parse(decodeOfferFragmentPayload(encoded));
      } catch {
        throw new PairingModelError("invalid_offer");
      }
    },
    async probe(offer, signal) {
      throwIfAborted(signal);
      const connection = relayConnectionForOffer(offer);
      let client: Awaited<ReturnType<typeof connectToDaemon>>["client"] | null = null;
      try {
        const connected = await connectToDaemon(connection, { serverId: offer.serverId });
        client = connected.client;
        throwIfAborted(signal);
        if (connected.serverId !== offer.serverId) {
          throw new PairingModelError("server_identity_mismatch");
        }
        return {
          serverId: connected.serverId,
          hostname: connected.hostname,
        } satisfies PairingProbeResult;
      } catch (error) {
        if (error instanceof PairingModelError) throw error;
        throw new PairingModelError("connection_failed");
      } finally {
        await client?.close().catch(() => undefined);
      }
    },
    trust(offer) {
      return trustOffer(input.getProfiles(), offer);
    },
    async save({ offer, hostname, signal }) {
      throwIfAborted(signal);
      if (trustOffer(input.getProfiles(), offer) === "known_key_mismatch") {
        throw new PairingModelError("known_key_mismatch");
      }
      throwIfAborted(signal);
      try {
        return await input.saveOffer(offer, hostname);
      } catch {
        throw new PairingModelError("save_failed");
      }
    },
    relayOrigin(offer) {
      const connection = relayConnectionForOffer(offer);
      return {
        value: `${connection.useTls ? "wss" : "ws"}://${connection.relayEndpoint}`,
        useTls: Boolean(connection.useTls),
      };
    },
  };
}

function offerFragment(rawOffer: string): string {
  const index = rawOffer.indexOf(OFFER_MARKER);
  const encoded = index === -1 ? "" : rawOffer.slice(index + OFFER_MARKER.length).trim();
  if (!encoded) throw new PairingModelError("invalid_offer");
  return encoded;
}

function relayConnectionForOffer(offer: ConnectionOffer): RelayHostConnection {
  const relayEndpoint = normalizeHostPort(offer.relay.endpoint);
  const useTls = offer.relay.useTls ?? shouldUseTlsForDefaultHostedRelay(relayEndpoint);
  return {
    id: useTls ? `relay:wss:${relayEndpoint}` : `relay:${relayEndpoint}`,
    type: "relay",
    relayEndpoint,
    useTls,
    daemonPublicKeyB64: offer.daemonPublicKeyB64,
  };
}

function trustOffer(
  profiles: readonly HostProfile[],
  offer: ConnectionOffer,
): "new" | "known" | "known_key_mismatch" {
  const knownKeys = profiles
    .filter((profile) => profile.serverId === offer.serverId)
    .flatMap((profile) => profile.connections)
    .filter((connection): connection is RelayHostConnection => connection.type === "relay")
    .map((connection) => connection.daemonPublicKeyB64);
  if (knownKeys.some((key) => key !== offer.daemonPublicKeyB64)) {
    return "known_key_mismatch";
  }
  return knownKeys.includes(offer.daemonPublicKeyB64) ? "known" : "new";
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new PairingModelError("connection_failed");
}
