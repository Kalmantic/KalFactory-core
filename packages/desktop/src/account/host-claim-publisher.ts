import {
  hostClaimFromConnectionOffer,
  type AccountHostClaim,
} from "@openkals/protocol/account-host-claim";
import { parseConnectionOfferFromUrl } from "@openkals/protocol/connection-offer";

export interface HostClaimPublisher {
  publish(input: { uid: string; idToken: string; claim: AccountHostClaim }): Promise<void>;
}

export type PublishHostClaimResult = "skipped" | "published";

export async function publishPairingOfferToAccount(input: {
  publisher: HostClaimPublisher;
  authorization: { uid: string; idToken: string } | null;
  url: string;
  hostname: string | null;
  now?: () => string;
}): Promise<PublishHostClaimResult> {
  if (!input.authorization) return "skipped";
  const offer = parseConnectionOfferFromUrl(input.url);
  if (!offer) {
    throw new Error("Pairing offer is missing");
  }
  const claim = hostClaimFromConnectionOffer({
    offer,
    hostname: input.hostname,
    publishedAt: (input.now ?? (() => new Date().toISOString()))(),
  });
  await input.publisher.publish({
    uid: input.authorization.uid,
    idToken: input.authorization.idToken,
    claim,
  });
  return "published";
}
