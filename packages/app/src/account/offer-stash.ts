const OFFER_STASH_KEY = "openfactory.pairing.offer";

export interface OfferStashStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function stashPairingOffer(url: string, storage: OfferStashStorage): void {
  if (!url.includes("#offer=")) return;
  storage.setItem(OFFER_STASH_KEY, url);
}

export function takeStashedPairingOffer(storage: OfferStashStorage): string | null {
  const url = storage.getItem(OFFER_STASH_KEY);
  storage.removeItem(OFFER_STASH_KEY);
  if (!url || !url.includes("#offer=")) return null;
  return url;
}
