import * as Linking from "expo-linking";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "expo-router";
import { isWeb } from "@/constants/platform";
import { takeStashedPairingOffer } from "@/account/offer-stash";
import { getHostRuntimeStore, useHostMutations } from "@/runtime/host-runtime";
import { buildNewWorkspaceRoute } from "@/utils/host-routes";
import { createPairingAdapter } from "./pairing-adapter";
import { PairingFormSheet } from "./pairing-form-sheet";

function isOfferLink(url: string | null): url is string {
  return Boolean(url?.includes("#offer="));
}

function scrubOfferFragment(url: string): void {
  if (!isWeb || typeof window === "undefined" || !url.includes("#offer=")) return;
  const hashIndex = window.location.href.indexOf("#offer=");
  if (hashIndex === -1) return;
  window.history.replaceState(null, "", window.location.href.slice(0, hashIndex));
}

/** Receives an offer but never writes it until the shared confirmation sheet is accepted. */
export function OfferLinkListener() {
  const router = useRouter();
  const { upsertConnectionFromOffer } = useHostMutations();
  const [offer, setOffer] = useState<string | null>(null);
  const savingRef = useRef(false);
  const pendingOfferRef = useRef<string | null>(null);
  const preserveNextCloseRef = useRef(false);
  const adapter = useMemo(
    () =>
      createPairingAdapter({
        getProfiles: () => getHostRuntimeStore().getHosts(),
        saveOffer: (decoded, hostname) => upsertConnectionFromOffer(decoded, hostname ?? undefined),
      }),
    [upsertConnectionFromOffer],
  );
  const close = useCallback(() => {
    if (preserveNextCloseRef.current) {
      preserveNextCloseRef.current = false;
      return;
    }
    setOffer(null);
  }, []);
  const saved = useCallback(() => {
    const pendingOffer = pendingOfferRef.current;
    pendingOfferRef.current = null;
    if (pendingOffer) {
      preserveNextCloseRef.current = true;
      setOffer(pendingOffer);
      return;
    }
    setOffer(null);
    router.replace(buildNewWorkspaceRoute());
  }, [router]);
  const saveStarted = useCallback(() => {
    savingRef.current = true;
  }, []);
  const saveFinished = useCallback((savedSuccessfully: boolean) => {
    savingRef.current = false;
    if (!savedSuccessfully && pendingOfferRef.current) {
      const pendingOffer = pendingOfferRef.current;
      pendingOfferRef.current = null;
      setOffer(pendingOffer);
    }
  }, []);

  useEffect(() => {
    let active = true;
    const receive = (url: string | null) => {
      if (!active || !isOfferLink(url)) return;
      scrubOfferFragment(url);
      if (savingRef.current) {
        pendingOfferRef.current = url;
        return;
      }
      setOffer(url);
    };
    if (isWeb && typeof sessionStorage !== "undefined") {
      const stashed = takeStashedPairingOffer(sessionStorage);
      if (stashed) receive(stashed);
    }
    void Linking.getInitialURL()
      .then(receive)
      .catch(() => undefined);
    const subscription = Linking.addEventListener("url", (event) => receive(event.url));
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  return (
    <PairingFormSheet
      key={offer ?? "offer"}
      visible={Boolean(offer)}
      adapter={adapter}
      initialOffer={offer ?? undefined}
      autoProbe
      onClose={close}
      onSaved={saved}
      onSaveStarted={saveStarted}
      onSaveFinished={saveFinished}
      testID="offer-link-confirm"
    />
  );
}
