import { z } from "zod";
import {
  ConnectionOfferSchema,
  encodeConnectionOfferToUrl,
  type ConnectionOffer,
} from "./connection-offer.js";

export const AccountHostClaimSchema = z.object({
  v: z.literal(1),
  serverId: z.string().min(1),
  daemonPublicKeyB64: z.string().min(1),
  relay: z.object({
    endpoint: z.string().min(1),
    useTls: z.boolean().optional(),
  }),
  hostname: z.string().min(1).optional(),
  publishedAt: z.string().min(1),
});

export type AccountHostClaim = z.infer<typeof AccountHostClaimSchema>;

export function connectionOfferFromHostClaim(claim: AccountHostClaim): ConnectionOffer {
  return ConnectionOfferSchema.parse({
    v: 2,
    serverId: claim.serverId,
    daemonPublicKeyB64: claim.daemonPublicKeyB64,
    relay: claim.relay,
  });
}

export function hostClaimFromConnectionOffer(input: {
  offer: ConnectionOffer;
  publishedAt: string;
  hostname?: string | null;
}): AccountHostClaim {
  return AccountHostClaimSchema.parse({
    v: 1,
    serverId: input.offer.serverId,
    daemonPublicKeyB64: input.offer.daemonPublicKeyB64,
    relay: input.offer.relay,
    publishedAt: input.publishedAt,
    ...(input.hostname ? { hostname: input.hostname } : {}),
  });
}

export function encodeHostClaimToOfferUrl(claim: AccountHostClaim, appBaseUrl: string): string {
  return encodeConnectionOfferToUrl(connectionOfferFromHostClaim(claim), appBaseUrl);
}
