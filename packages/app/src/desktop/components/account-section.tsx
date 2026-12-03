import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";
import { SettingsSection } from "@/screens/settings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { isElectronRuntime } from "@/desktop/host";
import { signOutAccount } from "@/desktop/account/desktop-account";
import {
  setDesktopAccountSnapshot,
  useDesktopAccountSnapshot,
} from "@/desktop/account/desktop-account-session";
import { DesktopAccountForm } from "@/desktop/components/desktop-account-form";
import type { AccountErrorCode } from "@/desktop/account/types";
import { appDistribution } from "@/constants/distribution";

export function AccountSection() {
  const { t } = useTranslation();
  const snapshot = useDesktopAccountSnapshot();
  const [pending, setPending] = useState(false);
  const [errorCode, setErrorCode] = useState<AccountErrorCode | null>(null);

  const applySignOutResult = useCallback((result: Awaited<ReturnType<typeof signOutAccount>>) => {
    if (result.ok) {
      setDesktopAccountSnapshot(result.snapshot);
      setErrorCode(null);
    } else {
      setErrorCode(result.code);
    }
  }, []);

  const signOut = useCallback(() => {
    setPending(true);
    setErrorCode(null);
    void signOutAccount()
      .then(applySignOutResult)
      .finally(() => setPending(false));
  }, [applySignOutResult]);

  if (!isElectronRuntime()) return null;

  if (!appDistribution.officialAccount) {
    return (
      <SettingsSection title={t("settings.account.title")}>
        <View style={settingsStyles.card}>
          <View style={settingsStyles.row}>
            <View style={settingsStyles.rowContent}>
              <Text style={settingsStyles.rowTitle}>
                {t("settings.account.errors.unavailable")}
              </Text>
            </View>
          </View>
        </View>
      </SettingsSection>
    );
  }

  const error = errorCode ? t(`settings.account.errors.${errorCode}`) : null;

  if (snapshot?.signedIn) {
    const title = snapshot.displayName?.trim() || snapshot.email || t("settings.account.signedIn");
    return (
      <SettingsSection title={t("settings.account.title")}>
        <View style={settingsStyles.card}>
          <View style={settingsStyles.row}>
            <View style={settingsStyles.rowContent}>
              <Text style={settingsStyles.rowTitle}>{title}</Text>
              {snapshot.email && snapshot.displayName ? (
                <Text style={settingsStyles.rowHint}>{snapshot.email}</Text>
              ) : null}
              <Text style={settingsStyles.rowHint}>{t("settings.account.signOutHint")}</Text>
            </View>
            <Button variant="outline" size="sm" onPress={signOut} disabled={pending}>
              {pending ? t("settings.account.signingOut") : t("settings.account.signOut")}
            </Button>
          </View>
        </View>
        {error ? <Alert variant="error" title={error} /> : null}
      </SettingsSection>
    );
  }

  return (
    <SettingsSection title={t("settings.account.title")}>
      <View style={[settingsStyles.card, styles.form]}>
        <DesktopAccountForm />
      </View>
    </SettingsSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  form: {
    padding: theme.spacing[4],
  },
}));
