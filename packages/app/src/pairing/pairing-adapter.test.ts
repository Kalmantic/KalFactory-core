import { beforeAll, describe, expect, test, vi } from "vitest";
import type { ConnectionOffer } from "@openkals/protocol/connection-offer";
import type { HostProfile } from "@/types/host-connection";
type CreatePairingAdapter = typeof import("./pairing-adapter").createPairingAdapter;

const OFFER: ConnectionOffer = {
  v: 2,
  serverId: "srv_pair",
  daemonPublicKeyB64: "key-new",
  relay: { endpoint: "relay.example.test:443", useTls: true },
};

function profile(key: string): HostProfile {
  return {
    serverId: OFFER.serverId,
    label: "Existing",
    appearance: { color: "none", badgeDisplay: null },
    lifecycle: {},
    preferredConnectionId: null,
    createdAt: "2026-09-07T00:00:00.000Z",
    updatedAt: "2026-09-07T00:00:00.000Z",
    connections: [
      {
        id: "relay:wss:relay.example.test:443",
        type: "relay",
        relayEndpoint: "relay.example.test:443",
        useTls: true,
        daemonPublicKeyB64: key,
      },
    ],
  };
}

describe("pairing adapter", () => {
  let createPairingAdapter: CreatePairingAdapter;

  beforeAll(async () => {
    vi.stubGlobal("__DEV__", true);
    ({ createPairingAdapter } = await import("./pairing-adapter"));
  });

  test("rechecks the live registry before saving and never replaces a trusted key", async () => {
    let profiles: HostProfile[] = [];
    let saves = 0;
    const adapter = createPairingAdapter({
      getProfiles: () => profiles,
      saveOffer: async () => {
        saves += 1;
        return profile("key-new");
      },
    });

    expect(adapter.trust(OFFER)).toBe("new");
    profiles = [profile("key-old")];

    await expect(
      adapter.save({ offer: OFFER, hostname: "Device", signal: new AbortController().signal }),
    ).rejects.toEqual(expect.objectContaining({ code: "known_key_mismatch" }));
    expect(saves).toBe(0);
  });
});
