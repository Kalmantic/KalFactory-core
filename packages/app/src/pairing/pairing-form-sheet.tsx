import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import type { HostProfile } from "@/types/host-connection";
import {
  AdaptiveModalSheet,
  AdaptiveTextInput,
  type SheetHeader,
} from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import {
  openPairingForm,
  type PairingAdapter,
  type PairingErrorCode,
  type PairingFormModel,
  type PairingFormState,
  type PairingReview,
} from "./pairing-form-model";

const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.spacing[4] },
  helper: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.base },
  label: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  input: {
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    color: theme.colors.foreground,
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
  },
  review: {
    gap: theme.spacing[2],
    padding: theme.spacing[4],
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface2,
  },
  reviewRow: { flexDirection: "row", gap: theme.spacing[2], flexWrap: "wrap" },
  value: { color: theme.colors.foreground, fontSize: theme.fontSize.base, flexShrink: 1 },
  error: { color: theme.colors.sendbackText, fontSize: theme.fontSize.base },
  footer: { flexDirection: "row", gap: theme.spacing[3] },
  flex: { flex: 1 },
}));

export interface PairingSaveResult {
  profile: HostProfile;
  serverId: string;
  hostname: string | null;
  isNewHost: boolean;
}

export function PairingFormSheet({
  visible,
  adapter,
  initialOffer,
  autoProbe = false,
  onClose,
  onSaved,
  onSaveStarted,
  onSaveFinished,
  testID = "pair-device-sheet",
}: {
  visible: boolean;
  adapter: PairingAdapter;
  initialOffer?: string;
  autoProbe?: boolean;
  onClose: () => void;
  onSaved?: (result: PairingSaveResult) => void;
  onSaveStarted?: () => void;
  onSaveFinished?: (saved: boolean) => void;
  testID?: string;
}) {
  const { t } = useTranslation();
  const model = useMemo<PairingFormModel>(
    () => openPairingForm({ adapter, initialOffer }),
    [adapter, initialOffer],
  );
  const state = useSyncExternalStore(model.subscribe, model.getState, model.getState);
  const [didAutoProbe, setDidAutoProbe] = useState(false);

  useEffect(() => () => model.close(), [model]);
  useEffect(() => {
    if (!visible || !autoProbe || didAutoProbe || !initialOffer) return;
    setDidAutoProbe(true);
    void model.probe();
  }, [autoProbe, didAutoProbe, initialOffer, model, visible]);

  const handleClose = useCallback(() => {
    if (state.status === "saving") return;
    model.close();
    onClose();
  }, [model, onClose, state.status]);
  const handleConfirm = useCallback(() => {
    const review = state.status === "review" ? state.review : null;
    if (!review) return;
    onSaveStarted?.();
    void model.confirm().then((profile) => {
      if (!profile) {
        onSaveFinished?.(false);
        return undefined;
      }
      onSaveFinished?.(true);
      onSaved?.({
        profile,
        serverId: review.serverId,
        hostname: review.hostname,
        isNewHost: review.trust === "new",
      });
      onClose();
      return undefined;
    });
  }, [model, onClose, onSaveFinished, onSaveStarted, onSaved, state]);
  const handleProbe = useCallback(() => {
    void model.probe();
  }, [model]);
  const header = useMemo<SheetHeader>(() => ({ title: t("pairing.link.title") }), [t]);
  let footer = null;
  if (state.status === "input" || state.status === "error") {
    footer = (
      <View style={styles.footer}>
        <Button
          style={styles.flex}
          variant="secondary"
          onPress={handleClose}
          testID="pair-device-cancel"
        >
          {t("pairing.link.actions.cancel")}
        </Button>
        <Button style={styles.flex} onPress={handleProbe} testID="pair-device-check">
          {t("pairing.link.actions.pair")}
        </Button>
      </View>
    );
  } else if (state.status === "review") {
    footer = (
      <View style={styles.footer}>
        <Button
          style={styles.flex}
          variant="secondary"
          onPress={handleClose}
          testID="pair-device-cancel"
        >
          {t("pairing.link.actions.cancel")}
        </Button>
        <Button style={styles.flex} onPress={handleConfirm} testID="pair-device-confirm">
          {"Pair device"}
        </Button>
      </View>
    );
  }

  return (
    <AdaptiveModalSheet header={header} visible={visible} onClose={handleClose} testID={testID}>
      <View style={styles.body}>{bodyFor(state, model, t)}</View>
      {footer}
    </AdaptiveModalSheet>
  );
}

function bodyFor(state: PairingFormState, model: PairingFormModel, t: (key: string) => string) {
  if (state.status === "probing")
    return <Text style={styles.helper}>{"Checking the encrypted connection…"}</Text>;
  if (state.status === "saving")
    return <Text style={styles.helper}>{"Saving this trusted device…"}</Text>;
  if (state.status === "review") return <Review review={state.review} />;
  if (state.status === "error") {
    return (
      <>
        <Text style={styles.error}>{errorMessage(state.code, t)}</Text>
        <OfferInput value={state.offerInput} model={model} t={t} />
      </>
    );
  }
  return state.status === "input" ? (
    <OfferInput value={state.offerInput} model={model} t={t} />
  ) : null;
}

function OfferInput({
  value,
  model,
  t,
}: {
  value: string;
  model: PairingFormModel;
  t: (key: string) => string;
}) {
  return (
    <>
      <Text style={styles.helper}>
        {"Paste a pairing link, then verify the device before saving it."}
      </Text>
      <Text style={styles.label}>{t("pairing.link.label")}</Text>
      <AdaptiveTextInput
        initialValue={value}
        onChangeText={model.setOfferInput}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        testID="pair-device-link"
        accessibilityLabel={t("pairing.link.label")}
        style={styles.input}
      />
    </>
  );
}

function Review({ review }: { review: PairingReview }) {
  return (
    <View style={styles.review} testID="pair-device-review">
      <Text style={styles.helper}>
        {review.trust === "known" ? "Known device — confirmation is still required." : "New device"}
      </Text>
      <ReviewRow label="Hostname" value={review.hostname ?? "Not provided"} />
      <ReviewRow label="Server ID" value={review.serverId} />
      <ReviewRow label="Relay" value={review.relayOrigin} />
      <ReviewRow label="Transport" value={review.useTls ? "TLS enabled" : "TLS not enabled"} />
    </View>
  );
}

function ReviewRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.reviewRow}>
      <Text style={styles.label}>{label}</Text>
      <Text style={styles.value}>{value}</Text>
    </View>
  );
}

function errorMessage(code: PairingErrorCode, t: (key: string) => string) {
  switch (code) {
    case "known_key_mismatch":
      return "This server is already paired with a different key. Remove the old connection intentionally before pairing this device.";
    case "server_identity_mismatch":
      return "The device did not prove the server identity in this link.";
    case "save_failed":
      return "We could not save this device. Your current connections were not changed.";
    case "invalid_offer":
      return t("pairing.link.errors.invalid");
    default:
      return t("pairing.link.errors.unableToPair");
  }
}
