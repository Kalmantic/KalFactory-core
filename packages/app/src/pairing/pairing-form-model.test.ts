import { describe, expect, test } from "vitest";
import type { ConnectionOffer } from "@openkals/protocol/connection-offer";
import type { HostProfile } from "@/types/host-connection";
import { PairingModelError, openPairingForm, type PairingAdapter } from "./pairing-form-model";

const OFFER: ConnectionOffer = {
  v: 2,
  serverId: "srv_pair",
  daemonPublicKeyB64: "public-key-a",
  relay: { endpoint: "relay.openkals.sh:443", useTls: true },
};

function adapter(input: {
  probe?: () => Promise<{ serverId: string; hostname: string | null }>;
  trust?: () => "new" | "known" | "known_key_mismatch";
  save?: () => Promise<HostProfile>;
}) {
  let saves = 0;
  const value: PairingAdapter = {
    decode: () => OFFER,
    probe: async () => input.probe?.() ?? { serverId: OFFER.serverId, hostname: "Mac mini" },
    trust: () => input.trust?.() ?? "new",
    save: async () => {
      saves += 1;
      return (
        (await input.save?.()) ?? {
          serverId: OFFER.serverId,
          label: "Mac mini",
          appearance: { color: "none", badgeDisplay: null },
          lifecycle: {},
          connections: [],
          preferredConnectionId: null,
          createdAt: "2026-09-07T00:00:00.000Z",
          updatedAt: "2026-09-07T00:00:00.000Z",
        }
      );
    },
    relayOrigin: () => ({ value: "wss://relay.openkals.sh:443", useTls: true }),
  };
  return { value, saves: () => saves };
}

describe("pairing form model", () => {
  test("does not save before explicit confirmation", async () => {
    const fake = adapter({});
    const form = openPairingForm({ adapter: fake.value, initialOffer: "https://app/#offer=value" });

    await form.probe();

    expect(form.getState()).toMatchObject({
      status: "review",
      review: {
        hostname: "Mac mini",
        serverId: "srv_pair",
        relayOrigin: "wss://relay.openkals.sh:443",
      },
    });
    expect(fake.saves()).toBe(0);
  });

  test("rejects a mismatched observed server without saving", async () => {
    const fake = adapter({
      probe: async () => ({ serverId: "srv_other", hostname: "Other host" }),
    });
    const form = openPairingForm({ adapter: fake.value, initialOffer: "https://app/#offer=value" });

    await form.probe();

    expect(form.getState()).toMatchObject({ status: "error", code: "server_identity_mismatch" });
    expect(fake.saves()).toBe(0);
  });

  test("rejects a known server with a different trusted relay key without saving", async () => {
    const fake = adapter({ trust: () => "known_key_mismatch" });
    const form = openPairingForm({ adapter: fake.value, initialOffer: "https://app/#offer=value" });

    await form.probe();

    expect(form.getState()).toMatchObject({ status: "error", code: "known_key_mismatch" });
    expect(fake.saves()).toBe(0);
  });

  test("same trusted key still requires and permits an explicit confirmation", async () => {
    const fake = adapter({ trust: () => "known" });
    const form = openPairingForm({ adapter: fake.value, initialOffer: "https://app/#offer=value" });

    await form.probe();
    expect(fake.saves()).toBe(0);
    await expect(form.confirm()).resolves.toMatchObject({ serverId: "srv_pair" });
    expect(fake.saves()).toBe(1);
  });

  test("close prevents a late probe from opening a review or saving", async () => {
    let finish!: (value: { serverId: string; hostname: string | null }) => void;
    const fake = adapter({
      probe: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    const form = openPairingForm({ adapter: fake.value, initialOffer: "https://app/#offer=value" });

    const probing = form.probe();
    form.close();
    finish({ serverId: OFFER.serverId, hostname: "Mac mini" });
    await probing;

    expect(form.getState()).toEqual({ status: "closed" });
    expect(fake.saves()).toBe(0);
  });

  test("surfaces an adapter save trust rejection without committing", async () => {
    const fake = adapter({
      save: async () => {
        throw new PairingModelError("known_key_mismatch");
      },
    });
    const form = openPairingForm({ adapter: fake.value, initialOffer: "https://app/#offer=value" });

    await form.probe();
    await form.confirm();

    expect(form.getState()).toMatchObject({ status: "error", code: "known_key_mismatch" });
    expect(fake.saves()).toBe(1);
  });
});
