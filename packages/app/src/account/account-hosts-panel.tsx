import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";
import { getHostRuntimeStore, useHostMutations } from "@/runtime/host-runtime";
import { createPairingAdapter } from "@/pairing/pairing-adapter";
import { PairingFormSheet } from "@/pairing/pairing-form-sheet";
import { createFirestoreHostClaimStore } from "./host-claim-store";
import { openAccountHostsModel } from "./account-hosts-model";
import { openFactoryFirebasePublicConfiguration } from "./firebase-public-configuration";
import { resolveWebAccountService, webContinueUri } from "./web-account-runtime";
import { WebAccountError } from "./identity-toolkit";

const EMPTY_ACCOUNT_HOSTS_STATE = { status: "signedOut" as const };

export function AccountHostsPanel({
  onHostAdded,
  onSelectOffer,
}: {
  onHostAdded?: () => void;
  onSelectOffer?: (url: string) => void;
}) {
  const { t } = useTranslation();
  const { upsertConnectionFromOffer } = useHostMutations();
  const accounts = resolveWebAccountService();
  const claims = useMemo(
    () =>
      accounts
        ? createFirestoreHostClaimStore({
            projectId: openFactoryFirebasePublicConfiguration.projectId,
          })
        : null,
    [accounts],
  );
  const model = useMemo(() => {
    if (!accounts || !claims) return null;
    return openAccountHostsModel({
      accounts,
      claims,
      continueUri: webContinueUri(),
      href: window.location.href,
    });
  }, [accounts, claims]);
  const state = useSyncExternalStore(
    model?.subscribe ?? emptySubscribe,
    () => model?.getState() ?? EMPTY_ACCOUNT_HOSTS_STATE,
    () => model?.getState() ?? EMPTY_ACCOUNT_HOSTS_STATE,
  );
  const [offer, setOffer] = useState<string | null>(null);
  const [signInError, setSignInError] = useState<string | null>(null);
  const adapter = useMemo(() => {
    if (onSelectOffer) return null;
    return createPairingAdapter({
      getProfiles: () => getHostRuntimeStore().getHosts(),
      saveOffer: (decoded, hostname) => upsertConnectionFromOffer(decoded, hostname ?? undefined),
    });
  }, [onSelectOffer, upsertConnectionFromOffer]);

  const onLoadError = useCallback(
    (error: unknown) => {
      if (error instanceof WebAccountError) {
        setSignInError(t(`settings.account.errors.${error.code}`));
        return;
      }
      setSignInError(t("settings.account.errors.unavailable"));
    },
    [t],
  );

  useLoad(model, onLoadError);

  const signIn = useCallback(() => {
    if (!model) return;
    setSignInError(null);
    void model.signIn().catch((error: unknown) => {
      if (error instanceof WebAccountError) {
        setSignInError(t(`settings.account.errors.${error.code}`));
        return;
      }
      setSignInError(t("settings.account.errors.unavailable"));
    });
  }, [model, t]);
  const signOut = useCallback(() => {
    void model?.signOut();
  }, [model]);
  const retry = useCallback(() => {
    void model?.load();
  }, [model]);
  const closeOffer = useCallback(() => {
    setOffer(null);
  }, []);
  const savedOffer = useCallback(() => {
    setOffer(null);
    onHostAdded?.();
  }, [onHostAdded]);
  const connectHost = useCallback(
    (serverId: string) => {
      if (!model) return;
      const url = model.connectUrl(serverId);
      if (!url) return;
      if (onSelectOffer) {
        onSelectOffer(url);
        return;
      }
      setOffer(url);
    },
    [model, onSelectOffer],
  );

  if (!model) return null;

  return (
    <View style={styles.root} testID="account-hosts-panel">
      {state.status === "signedOut" || state.status === "signingIn" ? (
        <View style={styles.card}>
          <Text style={styles.hint}>{t("pairing.account.signInHint")}</Text>
          <Button
            onPress={signIn}
            loading={state.status === "signingIn"}
            testID="account-hosts-sign-in"
          >
            {state.status === "signingIn"
              ? t("pairing.account.signingIn")
              : t("pairing.account.signIn")}
          </Button>
          {signInError ? <Alert variant="error" description={signInError} /> : null}
        </View>
      ) : (
        <View style={styles.card}>
          <Text style={styles.title}>
            {t("pairing.account.signedIn", {
              email: state.email ?? t("settings.account.signedIn"),
            })}
          </Text>
          <Button variant="outline" size="sm" onPress={signOut}>
            {t("pairing.account.signOut")}
          </Button>
          <Text style={styles.title}>{t("pairing.account.hostsTitle")}</Text>
          {state.hostsStatus === "loading" ? (
            <Text style={styles.hint}>{t("pairing.account.loadingHosts")}</Text>
          ) : null}
          {state.hostsStatus === "error" ? (
            <Alert variant="error" description={t("pairing.account.loadFailed")}>
              <Button variant="outline" size="sm" onPress={retry}>
                {t("pairing.account.retry")}
              </Button>
            </Alert>
          ) : null}
          {state.hostsStatus === "ready" && state.hosts.length === 0 ? (
            <Text style={styles.hint}>{t("pairing.account.hostsEmpty")}</Text>
          ) : null}
          {state.hosts.map((host) => (
            <AccountHostButton
              key={host.serverId}
              serverId={host.serverId}
              label={host.hostname ?? host.serverId}
              onConnect={connectHost}
            />
          ))}
        </View>
      )}
      {adapter ? (
        <PairingFormSheet
          key={offer ?? "account-host-offer"}
          visible={Boolean(offer)}
          adapter={adapter}
          initialOffer={offer ?? undefined}
          autoProbe
          onClose={closeOffer}
          onSaved={savedOffer}
        />
      ) : null}
    </View>
  );
}

function emptySubscribe(): () => void {
  return () => undefined;
}

function AccountHostButton({
  serverId,
  label,
  onConnect,
}: {
  serverId: string;
  label: string;
  onConnect: (serverId: string) => void;
}) {
  const onPress = useCallback(() => {
    onConnect(serverId);
  }, [onConnect, serverId]);
  return (
    <Button variant="secondary" onPress={onPress} testID={`account-host-${serverId}`}>
      {label}
    </Button>
  );
}

function useLoad(
  model: ReturnType<typeof openAccountHostsModel> | null,
  onError: (error: unknown) => void,
) {
  useEffect(() => {
    void model?.load().catch(onError);
  }, [model, onError]);
}

const styles = StyleSheet.create((theme) => ({
  root: {
    width: "100%",
    maxWidth: 420,
    marginBottom: theme.spacing[6],
  },
  card: {
    gap: theme.spacing[3],
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  hint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
}));
