import { describe, expect, it } from "vitest";
import { createFirestoreHostClaimStore, createMemoryHostClaimStore } from "./host-claim-store";
import type { AccountHostClaim } from "@openkals/protocol/account-host-claim";

const claim: AccountHostClaim = {
  v: 1,
  serverId: "server-123",
  daemonPublicKeyB64: "pubkey",
  relay: { endpoint: "relay.openfactoryai.co:443", useTls: true },
  hostname: "kashi-mac",
  publishedAt: "2026-09-12T10:00:00.000Z",
};

describe("host claim store", () => {
  it("lists only the signed-in user's machines", async () => {
    const store = createMemoryHostClaimStore();
    await store.publish({
      auth: { uid: "uid_1", idToken: "a" },
      claim,
    });
    await store.publish({
      auth: { uid: "uid_2", idToken: "b" },
      claim: { ...claim, serverId: "other" },
    });
    expect(await store.list({ uid: "uid_1", idToken: "a" })).toEqual([claim]);
  });

  it("writes Firestore without putting the offer URL in the document", async () => {
    const calls: Array<{ url: string; body: string }> = [];
    const store = createFirestoreHostClaimStore({
      projectId: "jusfactory-e5112",
      fetch: async (input, init) => {
        calls.push({ url: String(input), body: String(init?.body) });
        return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
      },
    });
    await store.publish({ auth: { uid: "uid_1", idToken: "id" }, claim });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toContain("/users/uid_1/hosts/server-123");
    expect(calls[0]?.body).toContain("pubkey");
    expect(calls[0]?.body).not.toContain("#offer=");
    expect(calls[0]?.body).not.toContain("openfactoryai-pair.web.app");
  });

  it("lists Firestore documents for the signed-in uid", async () => {
    const store = createFirestoreHostClaimStore({
      projectId: "jusfactory-e5112",
      fetch: async (input, init) => {
        expect(String(input)).toBe(
          "https://firestore.googleapis.com/v1/projects/jusfactory-e5112/databases/(default)/documents/users/uid_1/hosts",
        );
        expect(init?.method).toBeUndefined();
        expect(init?.headers).toEqual({ Authorization: "Bearer id" });
        return new Response(
          JSON.stringify({
            documents: [
              {
                fields: {
                  v: { integerValue: "1" },
                  serverId: { stringValue: "server-123" },
                  daemonPublicKeyB64: { stringValue: "pubkey" },
                  publishedAt: { stringValue: "2026-09-12T10:00:00.000Z" },
                  hostname: { stringValue: "kashi-mac" },
                  relay: {
                    mapValue: {
                      fields: {
                        endpoint: { stringValue: "relay.openfactoryai.co:443" },
                        useTls: { booleanValue: true },
                      },
                    },
                  },
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    });
    expect(await store.list({ uid: "uid_1", idToken: "id" })).toEqual([claim]);
  });
});
