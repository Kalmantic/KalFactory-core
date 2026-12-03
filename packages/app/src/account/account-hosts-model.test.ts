import { describe, expect, it } from "vitest";
import { openAccountHostsModel } from "./account-hosts-model";
import { createMemoryHostClaimStore } from "./host-claim-store";
import type { WebAccountService, WebAccountSnapshot } from "./web-account";
import { parseConnectionOfferFromUrl } from "@openkals/protocol/connection-offer";

function accounts(
  snapshot: WebAccountSnapshot,
  extra?: Partial<WebAccountService>,
): WebAccountService {
  return {
    subscribeAccountChanges: () => () => {},
    snapshot: async () => snapshot,
    authorization: async () => (snapshot.signedIn ? { uid: snapshot.uid, idToken: "id" } : null),
    signInGoogle: async () => undefined,
    completeGoogleReturn: async () => snapshot,
    signOut: async () => ({ signedIn: false }),
    ...extra,
  };
}

describe("account hosts model", () => {
  it("lists published machines for the signed-in account", async () => {
    const claims = createMemoryHostClaimStore();
    await claims.publish({
      auth: { uid: "uid_1", idToken: "id" },
      claim: {
        v: 1,
        serverId: "server-123",
        daemonPublicKeyB64: "pubkey",
        relay: { endpoint: "relay.openfactoryai.co:443", useTls: true },
        hostname: "kashi-mac",
        publishedAt: "2026-09-12T10:00:00.000Z",
      },
    });
    const model = openAccountHostsModel({
      accounts: accounts({
        signedIn: true,
        uid: "uid_1",
        email: "kashi@kalmantic.com",
        displayName: "Kashi",
      }),
      claims,
      continueUri: "https://openfactoryai-pair.web.app/",
      href: "https://openfactoryai-pair.web.app/",
    });
    await model.load();
    const state = model.getState();
    expect(state.status).toBe("signedIn");
    if (state.status !== "signedIn") throw new Error("expected signed in");
    expect(state.hosts).toHaveLength(1);
    const url = model.connectUrl("server-123");
    expect(url).toContain("#offer=");
    expect(new URL(url ?? "").search).toBe("");
    expect(parseConnectionOfferFromUrl(url ?? "")).toEqual({
      v: 2,
      serverId: "server-123",
      daemonPublicKeyB64: "pubkey",
      relay: { endpoint: "relay.openfactoryai.co:443", useTls: true },
    });
  });

  it("stays signed out when there is no session", async () => {
    const model = openAccountHostsModel({
      accounts: accounts({ signedIn: false }),
      claims: createMemoryHostClaimStore(),
      continueUri: "https://openfactoryai-pair.web.app/",
      href: "https://openfactoryai-pair.web.app/",
    });
    await model.load();
    expect(model.getState()).toEqual({ status: "signedOut" });
    expect(model.connectUrl("server-123")).toBeNull();
  });

  it("completes Google return on load before listing machines", async () => {
    const claims = createMemoryHostClaimStore();
    await claims.publish({
      auth: { uid: "uid_1", idToken: "id" },
      claim: {
        v: 1,
        serverId: "server-123",
        daemonPublicKeyB64: "pubkey",
        relay: { endpoint: "relay.openfactoryai.co:443", useTls: true },
        hostname: "kashi-mac",
        publishedAt: "2026-09-12T10:00:00.000Z",
      },
    });
    let completed = 0;
    const model = openAccountHostsModel({
      accounts: accounts(
        { signedIn: false },
        {
          completeGoogleReturn: async (href) => {
            completed += 1;
            expect(href).toBe("https://openfactoryai-pair.web.app/?code=1");
            return {
              signedIn: true,
              uid: "uid_1",
              email: "kashi@kalmantic.com",
              displayName: "Kashi",
            };
          },
          authorization: async () => ({ uid: "uid_1", idToken: "id" }),
        },
      ),
      claims,
      continueUri: "https://openfactoryai-pair.web.app/",
      href: "https://openfactoryai-pair.web.app/?code=1",
    });
    await model.load();
    expect(completed).toBe(1);
    expect(model.getState()).toEqual({
      status: "signedIn",
      email: "kashi@kalmantic.com",
      hosts: [
        {
          v: 1,
          serverId: "server-123",
          daemonPublicKeyB64: "pubkey",
          relay: { endpoint: "relay.openfactoryai.co:443", useTls: true },
          hostname: "kashi-mac",
          publishedAt: "2026-09-12T10:00:00.000Z",
        },
      ],
      hostsStatus: "ready",
      error: null,
    });
  });

  it("keeps the account signed in when the host list fails", async () => {
    const model = openAccountHostsModel({
      accounts: accounts({
        signedIn: true,
        uid: "uid_1",
        email: "kashi@kalmantic.com",
        displayName: "Kashi",
      }),
      claims: {
        list: async () => {
          throw new Error("Host claim store failed (403)");
        },
        publish: async () => undefined,
      },
      continueUri: "https://openfactoryai-pair.web.app/",
      href: "https://openfactoryai-pair.web.app/",
    });
    await model.load();
    expect(model.getState()).toEqual({
      status: "signedIn",
      email: "kashi@kalmantic.com",
      hosts: [],
      hostsStatus: "error",
      error: "loadFailed",
    });
  });
});
