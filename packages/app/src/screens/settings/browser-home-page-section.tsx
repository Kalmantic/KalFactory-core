import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { DEFAULT_BROWSER_HOME_PAGE, useBrowserHomePageStore } from "@/desktop/browser/home-page";
import { SettingsSection } from "@/screens/settings/settings-section";
import { settingsStyles } from "@/styles/settings";

/** The page a new browser tab opens. Stored in this app; the default is the product site. */
export function BrowserHomePageSection() {
  const { t } = useTranslation();
  const homePage = useBrowserHomePageStore((state) => state.homePage);
  const setHomePage = useBrowserHomePageStore((state) => state.setHomePage);
  const [resetKey, setResetKey] = useState(0);
  const shown = homePage ?? DEFAULT_BROWSER_HOME_PAGE;
  const change = useCallback((value: string) => setHomePage(value.trim()), [setHomePage]);
  const useBlank = useCallback(() => {
    setHomePage("");
    setResetKey((key) => key + 1);
  }, [setHomePage]);
  const useDefault = useCallback(() => {
    setHomePage(null);
    setResetKey((key) => key + 1);
  }, [setHomePage]);
  return (
    <SettingsSection title={t("settings.host.factory.browser.title")}>
      <View style={[settingsStyles.card, styles.card]}>
        <Field
          label={t("settings.host.factory.browser.homePage")}
          hint={t("settings.host.factory.browser.homePageHint")}
        >
          <FormTextInput
            initialValue={shown}
            resetKey={`${String(resetKey)}`}
            onChangeText={change}
            placeholder="about:blank"
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel={t("settings.host.factory.browser.homePage")}
            testID="browser-home-page-input"
          />
        </Field>
        <View style={styles.actions}>
          <Button variant="secondary" size="sm" onPress={useBlank} disabled={homePage === ""}>
            {t("settings.host.factory.browser.blank")}
          </Button>
          <Button variant="secondary" size="sm" onPress={useDefault} disabled={homePage === null}>
            {t("settings.host.factory.browser.default")}
          </Button>
        </View>
      </View>
    </SettingsSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: { padding: theme.spacing[3], gap: theme.spacing[2] },
  actions: { flexDirection: "row", gap: theme.spacing[2] },
}));
