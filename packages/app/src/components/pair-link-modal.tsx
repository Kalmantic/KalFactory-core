import { useMemo } from "react";
import type { HostProfile } from "@/types/host-connection";
import { getHostRuntimeStore, useHostMutations } from "@/runtime/host-runtime";
import { createPairingAdapter } from "@/pairing/pairing-adapter";
import { PairingFormSheet } from "@/pairing/pairing-form-sheet";

export interface PairLinkModalProps {
  visible: boolean;
  onClose: () => void;
  onCancel?: () => void;
  initialOffer?: string;
  autoProbe?: boolean;
  onSaved?: (result: {
    profile: HostProfile;
    serverId: string;
    hostname: string | null;
    isNewHost: boolean;
  }) => void;
}

/** Paste entry point for the same verified pairing flow used by QR and offer links. */
export function PairLinkModal({
  visible,
  onClose,
  onCancel,
  initialOffer,
  autoProbe = false,
  onSaved,
}: PairLinkModalProps) {
  const { upsertConnectionFromOffer } = useHostMutations();
  const adapter = useMemo(
    () =>
      createPairingAdapter({
        getProfiles: () => getHostRuntimeStore().getHosts(),
        saveOffer: (offer, hostname) => upsertConnectionFromOffer(offer, hostname ?? undefined),
      }),
    [upsertConnectionFromOffer],
  );
  return (
    <PairingFormSheet
      key={initialOffer ?? (visible ? "open" : "closed")}
      visible={visible}
      adapter={adapter}
      initialOffer={initialOffer}
      autoProbe={autoProbe}
      onClose={onCancel ?? onClose}
      onSaved={onSaved}
      testID="pair-link-modal"
    />
  );
}
