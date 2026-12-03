import { describe, expect, it } from "vitest";
import { stashPairingOffer, takeStashedPairingOffer } from "./offer-stash";

function memoryStorage(): {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
} {
  const values = new Map<string, string>();
  return {
    getItem(key) {
      return values.get(key) ?? null;
    },
    setItem(key, value) {
      values.set(key, value);
    },
    removeItem(key) {
      values.delete(key);
    },
  };
}

describe("pairing offer stash", () => {
  it("round-trips an offer URL and does not keep it after take", () => {
    const storage = memoryStorage();
    const url = "https://openfactoryai-pair.web.app/#offer=abc";
    stashPairingOffer(url, storage);
    expect(takeStashedPairingOffer(storage)).toBe(url);
    expect(takeStashedPairingOffer(storage)).toBeNull();
  });

  it("ignores URLs without an offer fragment", () => {
    const storage = memoryStorage();
    stashPairingOffer("https://openfactoryai-pair.web.app/?code=1", storage);
    expect(takeStashedPairingOffer(storage)).toBeNull();
  });
});
