import { describe, expect, it } from "vitest";
import {
  AccountHostClaimSchema,
  connectionOfferFromHostClaim,
  encodeHostClaimToOfferUrl,
  hostClaimFromConnectionOffer,
} from "./account-host-claim.js";
import { ConnectionOfferSchema, parseConnectionOfferFromUrl } from "./connection-offer.js";

describe("account host claim", () => {
  const offer = ConnectionOfferSchema.parse({
    v: 2,
    serverId: "server-123",
    daemonPublicKeyB64: "pubkey",
    relay: { endpoint: "relay.openfactoryai.co:443", useTls: true },
  });

  it("builds a claim from an offer without putting the URL in the document", () => {
    expect(
      hostClaimFromConnectionOffer({
        offer,
        publishedAt: "2026-09-12T10:00:00.000Z",
        hostname: "kashi-mac",
      }),
    ).toEqual({
      v: 1,
      serverId: "server-123",
      daemonPublicKeyB64: "pubkey",
      relay: { endpoint: "relay.openfactoryai.co:443", useTls: true },
      hostname: "kashi-mac",
      publishedAt: "2026-09-12T10:00:00.000Z",
    });
  });

  it("omits an empty hostname", () => {
    expect(
      hostClaimFromConnectionOffer({
        offer,
        publishedAt: "2026-09-12T10:00:00.000Z",
        hostname: "",
      }).hostname,
    ).toBeUndefined();
  });

  it("reconstructs a pairing URL from a claim", () => {
    const claim = AccountHostClaimSchema.parse({
      v: 1,
      serverId: "server-123",
      daemonPublicKeyB64: "pubkey",
      relay: { endpoint: "relay.openfactoryai.co:443", useTls: true },
      publishedAt: "2026-09-12T10:00:00.000Z",
    });
    const url = encodeHostClaimToOfferUrl(claim, "https://openfactoryai-pair.web.app");
    expect(parseConnectionOfferFromUrl(url)).toEqual(connectionOfferFromHostClaim(claim));
  });
});
