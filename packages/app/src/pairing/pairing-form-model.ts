import type { ConnectionOffer } from "@openkals/protocol/connection-offer";
import type { HostProfile } from "@/types/host-connection";

export type PairingErrorCode =
  | "invalid_offer"
  | "connection_failed"
  | "server_identity_mismatch"
  | "known_key_mismatch"
  | "save_failed";

export interface PairingReview {
  hostname: string | null;
  serverId: string;
  relayOrigin: string;
  useTls: boolean;
  trust: "new" | "known";
}

export type PairingFormState =
  | { status: "input"; offerInput: string; error: null }
  | { status: "probing"; offerInput: string }
  | { status: "review"; review: PairingReview }
  | { status: "saving"; review: PairingReview }
  | { status: "error"; offerInput: string; code: PairingErrorCode; review: PairingReview | null }
  | { status: "closed" };

export interface PairingProbeResult {
  hostname: string | null;
  serverId: string;
}

export interface PairingAdapter {
  decode(rawOffer: string): ConnectionOffer;
  probe(offer: ConnectionOffer, signal: AbortSignal): Promise<PairingProbeResult>;
  trust(offer: ConnectionOffer): "new" | "known" | "known_key_mismatch";
  save(input: {
    offer: ConnectionOffer;
    hostname: string | null;
    signal: AbortSignal;
  }): Promise<HostProfile>;
  relayOrigin(offer: ConnectionOffer): { value: string; useTls: boolean };
}

export interface PairingFormModel {
  getState(): PairingFormState;
  subscribe(listener: () => void): () => void;
  close(): void;
  setOfferInput(value: string): void;
  probe(): Promise<void>;
  confirm(): Promise<HostProfile | null>;
}

export function openPairingForm(input: {
  adapter: PairingAdapter;
  initialOffer?: string;
}): PairingFormModel {
  let state: PairingFormState = {
    status: "input",
    offerInput: input.initialOffer ?? "",
    error: null,
  };
  let generation = 0;
  let controller: AbortController | null = null;
  const listeners = new Set<() => void>();
  let pending: { offer: ConnectionOffer; hostname: string | null; review: PairingReview } | null =
    null;

  const publish = (next: PairingFormState) => {
    state = next;
    for (const listener of listeners) listener();
  };
  const supersede = () => {
    generation += 1;
    controller?.abort();
    controller = null;
    return generation;
  };
  const current = (command: number) => command === generation && state.status !== "closed";

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      supersede();
      pending = null;
      publish({ status: "closed" });
    },
    setOfferInput(value) {
      if (state.status === "closed" || state.status === "probing" || state.status === "saving") {
        return;
      }
      pending = null;
      publish({ status: "input", offerInput: value, error: null });
    },
    async probe() {
      if (state.status === "closed" || state.status === "probing" || state.status === "saving") {
        return;
      }
      if (state.status !== "input" && state.status !== "error") return;
      const offerInput = state.offerInput.trim();
      if (!offerInput) {
        publish({ status: "error", offerInput, code: "invalid_offer", review: null });
        return;
      }
      const command = supersede();
      let offer: ConnectionOffer;
      try {
        offer = input.adapter.decode(offerInput);
      } catch {
        if (current(command)) {
          publish({ status: "error", offerInput, code: "invalid_offer", review: null });
        }
        return;
      }
      const nextController = new AbortController();
      controller = nextController;
      publish({ status: "probing", offerInput });
      try {
        const observed = await input.adapter.probe(offer, nextController.signal);
        if (!current(command)) return;
        if (observed.serverId !== offer.serverId) {
          publish({ status: "error", offerInput, code: "server_identity_mismatch", review: null });
          return;
        }
        const trust = input.adapter.trust(offer);
        if (trust === "known_key_mismatch") {
          publish({ status: "error", offerInput, code: "known_key_mismatch", review: null });
          return;
        }
        const relay = input.adapter.relayOrigin(offer);
        const review: PairingReview = {
          hostname: observed.hostname,
          serverId: observed.serverId,
          relayOrigin: relay.value,
          useTls: relay.useTls,
          trust,
        };
        pending = { offer, hostname: observed.hostname, review };
        publish({ status: "review", review });
      } catch (error) {
        if (current(command)) {
          publish({
            status: "error",
            offerInput,
            code: error instanceof PairingModelError ? error.code : "connection_failed",
            review: null,
          });
        }
      } finally {
        if (command === generation) controller = null;
      }
    },
    async confirm() {
      if (state.status !== "review" || !pending) return null;
      const command = supersede();
      const nextController = new AbortController();
      controller = nextController;
      const captured = pending;
      publish({ status: "saving", review: captured.review });
      try {
        const profile = await input.adapter.save({
          offer: captured.offer,
          hostname: captured.hostname,
          signal: nextController.signal,
        });
        if (!current(command)) return null;
        pending = null;
        publish({ status: "closed" });
        return profile;
      } catch (error) {
        if (!current(command)) return null;
        const code: PairingErrorCode =
          error instanceof PairingModelError ? error.code : "save_failed";
        publish({ status: "error", offerInput: "", code, review: captured.review });
        return null;
      } finally {
        if (command === generation) controller = null;
      }
    },
  };
}

export class PairingModelError extends Error {
  constructor(readonly code: PairingErrorCode) {
    super(code);
    this.name = "PairingModelError";
  }
}
