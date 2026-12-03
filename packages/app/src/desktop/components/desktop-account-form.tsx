import { useCallback, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";
import { useDesktopAccountFormModel } from "@/desktop/account/use-desktop-account-form-model";

export function DesktopAccountForm() {
  const { t } = useTranslation();
  const model = useDesktopAccountFormModel();
  const state = useSyncExternalStore(model.subscribe, model.getState, model.getState);
  const pending = state.status === "pending";
  const googleBusy = pending && state.provider === "google";
  const microsoftBusy = pending && state.provider === "microsoft";
  const google = useCallback(() => void model.signIn("google"), [model]);
  const microsoft = useCallback(() => void model.signIn("microsoft"), [model]);
  const error =
    state.status === "idle" && state.error ? t(`settings.account.errors.${state.error}`) : null;

  return (
    <View style={styles.root}>
      <Button variant="default" onPress={google} disabled={pending} testID="desktop-account-google">
        {googleBusy ? t("settings.account.googleBusy") : t("settings.account.google")}
      </Button>
      <Button
        variant="outline"
        onPress={microsoft}
        disabled={pending}
        testID="desktop-account-microsoft"
      >
        {microsoftBusy ? t("settings.account.microsoftBusy") : t("settings.account.microsoft")}
      </Button>
      {error ? <Alert variant="error" title={error} /> : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: {
    width: "100%",
    gap: theme.spacing[4],
  },
}));
