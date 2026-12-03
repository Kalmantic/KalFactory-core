import { describe, expect, it } from "vitest";
import { encodeConnectionOfferToUrl } from "@openkals/protocol/connection-offer";
import { publishPairingOfferToAccount } from "./host-claim-publisher.js";
import type { AccountHostClaim } from "@openkals/protocol/account-host-claim";

describe("publish pairing offer to account", () => {
  const offerUrl = encodeConnectionOfferToUrl(
    {
      v: 2,
      serverId: "server-123",
      daemonPublicKeyB64: "pubkey",
      relay: { endpoint: "relay.openfactoryai.co:443", useTls: true },
    },
    "https://openfactoryai-pair.web.app",
  );

  it("skips when the desktop account is signed out", async () => {
    const published: AccountHostClaim[] = [];
    expect(
      await publishPairingOfferToAccount({
        authorization: null,
        url: offerUrl,
        hostname: "kashi-mac",
        publisher: {
          publish: async ({ claim }) => {
            published.push(claim);
          },
        },
      }),
    ).toBe("skipped");
    expect(published).toEqual([]);
  });

  it("publishes the public offer fields for the signed-in uid", async () => {
    const published: AccountHostClaim[] = [];
    expect(
      await publishPairingOfferToAccount({
        authorization: { uid: "uid_1", idToken: "id" },
        url: offerUrl,
        hostname: "kashi-mac",
        now: () => "2026-09-12T10:00:00.000Z",
        publisher: {
          publish: async ({ uid, claim }) => {
            expect(uid).toBe("uid_1");
            published.push(claim);
          },
        },
      }),
    ).toBe("published");
    expect(published).toEqual([
      {
        v: 1,
        serverId: "server-123",
        daemonPublicKeyB64: "pubkey",
        relay: { endpoint: "relay.openfactoryai.co:443", useTls: true },
        hostname: "kashi-mac",
        publishedAt: "2026-09-12T10:00:00.000Z",
      },
    ]);
  });
});
