import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { useLocalSearchParams, useRouter, type Href } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet } from "react-native-unistyles";
import { CameraView, useCameraPermissions } from "expo-camera";
import type { BarcodeScanningResult, BarcodeSettings } from "expo-camera";
import { getHostRuntimeStore, useHostMutations } from "@/runtime/host-runtime";
import { buildHostRootRoute, buildSettingsHostRoute } from "@/utils/host-routes";
import { isWeb } from "@/constants/platform";
import { BackHeader } from "@/components/headers/back-header";
import { Button } from "@/components/ui/button";
import { createPairingAdapter } from "@/pairing/pairing-adapter";
import { PairingFormSheet } from "@/pairing/pairing-form-sheet";
import { SPACING } from "@/styles/theme";

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
  },
  body: {
    flex: 1,
    paddingHorizontal: theme.spacing[6],
  },
  cameraWrap: {
    flex: 1,
    overflow: "hidden",
    borderRadius: theme.borderRadius.xl,
    backgroundColor: theme.colors.surface2,
  },
  camera: {
    flex: 1,
  },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: "center",
    alignItems: "center",
  },
  scanFrame: {
    width: 260,
    height: 260,
  },
  cornerBase: {
    position: "absolute",
    width: 36,
    height: 36,
  },
  cornerOutline: {
    borderColor: "#000000",
    borderWidth: 8,
  },
  corner: {
    borderColor: "#ffffff",
    borderWidth: 4,
  },
  cornerTL: {
    left: 0,
    top: 0,
    borderRightWidth: 0,
    borderBottomWidth: 0,
    borderTopLeftRadius: 12,
  },
  cornerTR: {
    right: 0,
    top: 0,
    borderLeftWidth: 0,
    borderBottomWidth: 0,
    borderTopRightRadius: 12,
  },
  cornerBL: {
    left: 0,
    bottom: 0,
    borderRightWidth: 0,
    borderTopWidth: 0,
    borderBottomLeftRadius: 12,
  },
  cornerBR: {
    right: 0,
    bottom: 0,
    borderLeftWidth: 0,
    borderTopWidth: 0,
    borderBottomRightRadius: 12,
  },
  helperText: {
    marginTop: theme.spacing[6],
    color: theme.colors.foreground,
    textAlign: "center",
    fontSize: theme.fontSize.base,
  },
  permissionCard: {
    marginTop: theme.spacing[6],
    padding: theme.spacing[6],
    borderRadius: theme.borderRadius.xl,
    backgroundColor: theme.colors.surface2,
    gap: theme.spacing[4],
  },
  permissionTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
  },
  permissionBody: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
}));

function extractOfferUrlFromScan(result: BarcodeScanningResult): string | null {
  const raw = typeof result.data === "string" ? result.data.trim() : "";
  if (!raw) return null;

  if (raw.includes("#offer=")) return raw;

  return null;
}

export default function PairScanScreen() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const params = useLocalSearchParams<{
    source?: string;
  }>();
  const source = typeof params.source === "string" ? params.source : "settings";
  const { upsertConnectionFromOffer } = useHostMutations();

  const [permission, requestPermission] = useCameraPermissions();
  const [isPairing, setIsPairing] = useState(false);
  const [scannedOffer, setScannedOffer] = useState<string | null>(null);
  const lastScannedRef = useRef<string | null>(null);

  const navigateToPairedHost = useCallback(
    (serverId: string) => {
      if (source === "onboarding") {
        router.replace(buildHostRootRoute(serverId));
        return;
      }
      router.replace(buildSettingsHostRoute(serverId));
    },
    [router, source],
  );

  const closeToSource = useCallback(() => {
    try {
      router.back();
    } catch {
      router.replace("/" as Href);
    }
  }, [router]);

  useEffect(() => {
    if (isWeb) return;
    if (permission && permission.granted) return;
    void requestPermission().catch(() => undefined);
  }, [permission, requestPermission]);

  const pairingAdapter = useMemo(
    () =>
      createPairingAdapter({
        getProfiles: () => getHostRuntimeStore().getHosts(),
        saveOffer: (offer, hostname) => upsertConnectionFromOffer(offer, hostname ?? undefined),
      }),
    [upsertConnectionFromOffer],
  );

  const handleScan = useCallback(
    (result: BarcodeScanningResult) => {
      if (isPairing) return;
      const offerUrl = extractOfferUrlFromScan(result);
      if (!offerUrl) return;

      if (lastScannedRef.current === offerUrl) return;
      lastScannedRef.current = offerUrl;

      setIsPairing(true);
      setScannedOffer(offerUrl);
    },
    [isPairing],
  );
  const closePairingReview = useCallback(() => {
    lastScannedRef.current = null;
    setScannedOffer(null);
    setIsPairing(false);
  }, []);
  const saveScannedPairing = useCallback(
    ({ profile }: { profile: { serverId: string } }) => navigateToPairedHost(profile.serverId),
    [navigateToPairedHost],
  );

  const handleRouterBack = useCallback(() => router.back(), [router]);
  const handleRequestPermission = useCallback(() => {
    void requestPermission();
  }, [requestPermission]);

  const bodyStyle = useMemo(
    () => [styles.body, { paddingBottom: insets.bottom + SPACING[6] }],
    [insets.bottom],
  );

  if (isWeb) {
    return (
      <View style={styles.container}>
        <BackHeader title={t("pairing.scan.title")} onBack={handleRouterBack} />
        <View style={bodyStyle}>
          <View style={styles.permissionCard}>
            <Text style={styles.permissionTitle}>{t("pairing.scan.webUnavailableTitle")}</Text>
            <Text style={styles.permissionBody}>{t("pairing.scan.webUnavailableBody")}</Text>
            <Button onPress={closeToSource}>{t("pairing.scan.backToSettings")}</Button>
          </View>
        </View>
      </View>
    );
  }

  const granted = Boolean(permission?.granted);

  return (
    <View style={styles.container}>
      <BackHeader title={t("pairing.scan.title")} onBack={closeToSource} />

      <View style={bodyStyle}>
        {!granted ? (
          <View style={styles.permissionCard}>
            <Text style={styles.permissionTitle}>{t("pairing.scan.cameraPermissionTitle")}</Text>
            <Text style={styles.permissionBody}>{t("pairing.scan.cameraPermissionBody")}</Text>
            <Button onPress={handleRequestPermission}>{t("pairing.scan.grantPermission")}</Button>
          </View>
        ) : (
          <View style={styles.cameraWrap}>
            <CameraView
              style={styles.camera}
              facing="back"
              barcodeScannerSettings={BARCODE_SCANNER_SETTINGS}
              onBarcodeScanned={handleScan}
            />
            <View style={styles.overlay} pointerEvents="none">
              <View style={styles.scanFrame}>
                <View style={[styles.cornerBase, styles.cornerOutline, styles.cornerTL]} />
                <View style={[styles.cornerBase, styles.cornerOutline, styles.cornerTR]} />
                <View style={[styles.cornerBase, styles.cornerOutline, styles.cornerBL]} />
                <View style={[styles.cornerBase, styles.cornerOutline, styles.cornerBR]} />
                <View style={[styles.cornerBase, styles.corner, styles.cornerTL]} />
                <View style={[styles.cornerBase, styles.corner, styles.cornerTR]} />
                <View style={[styles.cornerBase, styles.corner, styles.cornerBL]} />
                <View style={[styles.cornerBase, styles.corner, styles.cornerBR]} />
              </View>
              {isPairing ? (
                <Text style={styles.helperText}>{t("pairing.scan.pairing")}</Text>
              ) : null}
            </View>
          </View>
        )}
      </View>
      <PairingFormSheet
        key={scannedOffer ?? "scan"}
        visible={Boolean(scannedOffer)}
        adapter={pairingAdapter}
        initialOffer={scannedOffer ?? undefined}
        autoProbe
        onClose={closePairingReview}
        onSaved={saveScannedPairing}
        testID="pair-scan-confirm"
      />
    </View>
  );
}

const BARCODE_SCANNER_SETTINGS: BarcodeSettings = { barcodeTypes: ["qr"] };
