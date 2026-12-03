import { type ReactNode, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { QuietFactoryLockup } from "@/components/quiet-factory-lockup";
import { TitlebarDragRegion } from "@/components/desktop/titlebar-drag-region";
import { getIsElectron } from "@/constants/platform";
import {
  readDesktopAccountRequiredFlag,
  requiresDesktopAccount,
  resolveDesktopAccountGate,
} from "@/desktop/account/desktop-account-gate";
import {
  loadDesktopAccountSession,
  subscribeDesktopAccountEvents,
  useDesktopAccountSnapshot,
} from "@/desktop/account/desktop-account-session";
import { DesktopAccountForm } from "@/desktop/components/desktop-account-form";

export function DesktopAccountGate({ children }: { children: ReactNode }) {
  const snapshot = useDesktopAccountSnapshot();
  const userAgent = typeof navigator === "undefined" ? "" : navigator.userAgent;
  const isElectron = requiresDesktopAccount({
    hasElectronBridge: getIsElectron(),
    userAgent,
    accountRequired: readDesktopAccountRequiredFlag(),
  });

  useEffect(() => {
    void loadDesktopAccountSession();
    return subscribeDesktopAccountEvents();
  }, []);

  const phase = resolveDesktopAccountGate({ isElectron, snapshot });
  if (phase === "loading") {
    return <DesktopAccountLoadingScreen />;
  }
  if (phase === "gate") {
    return <DesktopSignInScreen />;
  }
  return children;
}

function DesktopAccountLoadingScreen() {
  return (
    <View testID="desktop-account-gate-loading" style={styles.screen}>
      <TitlebarDragRegion />
      <QuietFactoryLockup markSize={36} />
    </View>
  );
}

function DesktopSignInScreen() {
  const { t } = useTranslation();

  return (
    <View testID="desktop-account-gate" style={styles.screen}>
      <TitlebarDragRegion />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.content}>
          <QuietFactoryLockup markSize={36} />
          <View style={styles.copy}>
            <Text style={styles.title}>{t("settings.account.launchTitle")}</Text>
            <Text style={styles.hint}>{t("settings.account.launchHint")}</Text>
          </View>
          <DesktopAccountForm />
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  screen: {
    position: "relative",
    flex: 1,
    backgroundColor: theme.colors.surface0,
    alignItems: "center",
    justifyContent: "center",
  },
  scroll: {
    flex: 1,
    width: "100%",
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: theme.spacing[6],
  },
  content: {
    width: "100%",
    maxWidth: 420,
    alignItems: "center",
    gap: theme.spacing[6],
  },
  copy: {
    alignItems: "center",
    gap: theme.spacing[2],
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    textAlign: "center",
  },
  hint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
}));
