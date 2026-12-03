import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { ArrowUpRight, Check, Github, Terminal } from "lucide-react-native";
import * as Clipboard from "expo-clipboard";
import { Button } from "@/components/ui/button";
import { useCliInstall } from "@/desktop/hooks/use-install-status";
import { SettingsSection } from "@/screens/settings/settings-section";
import { settingsStyles } from "@/styles/settings";
import type { Theme } from "@/styles/theme";
import { openExternalUrl } from "@/utils/open-external-url";
import { shouldUseDesktopDaemon } from "@/desktop/daemon/desktop-daemon";

const CLI_DOCS_URL = "https://openkals.sh/docs/cli";
const GITHUB_SIGN_IN_COMMAND = "gh auth login";

const ThemedGithub = withUnistyles(Github);
const ThemedTerminal = withUnistyles(Terminal);
const ThemedCheck = withUnistyles(Check);
const ThemedArrowUpRight = withUnistyles(ArrowUpRight);
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const foregroundColorMapping = (theme: Theme) => ({ color: theme.colors.foreground });

export function IntegrationsSection() {
  const { t } = useTranslation();
  const showSection = shouldUseDesktopDaemon();
  const { status, isInstalling, install, refresh } = useCliInstall();
  const [copiedGithub, setCopiedGithub] = useState(false);
  useFocusEffect(
    useCallback(() => {
      if (showSection) refresh();
      return undefined;
    }, [refresh, showSection]),
  );
  const docsIcon = useMemo(() => <ThemedArrowUpRight size={14} uniProps={mutedColorMapping} />, []);
  const handleOpenDocs = useCallback(() => {
    void openExternalUrl(CLI_DOCS_URL);
  }, []);
  const handleCopyGithubSignIn = useCallback(() => {
    void Clipboard.setStringAsync(GITHUB_SIGN_IN_COMMAND).then(() => {
      setCopiedGithub(true);
      return undefined;
    });
  }, []);
  const trailing = useMemo(
    () => (
      <Button
        variant="ghost"
        size="sm"
        leftIcon={docsIcon}
        textStyle={settingsStyles.sectionHeaderLinkText}
        style={settingsStyles.sectionHeaderLink}
        onPress={handleOpenDocs}
        accessibilityLabel={t("settings.integrations.docs.openCli")}
      >
        {t("settings.integrations.docs.cli")}
      </Button>
    ),
    [docsIcon, handleOpenDocs, t],
  );
  if (!showSection) return null;
  return (
    <>
      <SettingsSection title={t("settings.integrations.github.title")}>
        <View style={settingsStyles.card} testID="settings-integrations-github-card">
          <View style={settingsStyles.row}>
            <View style={settingsStyles.rowContent}>
              <View style={styles.rowTitleRow}>
                <ThemedGithub size={20} uniProps={foregroundColorMapping} />
                <Text style={settingsStyles.rowTitle}>
                  {t("settings.integrations.github.title")}
                </Text>
              </View>
              <Text style={settingsStyles.rowHint}>
                {t("settings.integrations.github.description")}
              </Text>
              <Text style={styles.command}>{GITHUB_SIGN_IN_COMMAND}</Text>
            </View>
            <Button variant="outline" size="sm" onPress={handleCopyGithubSignIn}>
              {copiedGithub
                ? t("settings.integrations.github.copied")
                : t("settings.integrations.github.signIn")}
            </Button>
          </View>
        </View>
      </SettingsSection>
      <SettingsSection title={t("settings.integrations.title")} trailing={trailing}>
        <View style={settingsStyles.card}>
          <View style={settingsStyles.row}>
            <View style={settingsStyles.rowContent}>
              <View style={styles.rowTitleRow}>
                <ThemedTerminal size={20} uniProps={foregroundColorMapping} />
                <Text style={settingsStyles.rowTitle}>
                  {t("settings.integrations.commandLine.title")}
                </Text>
              </View>
              <Text style={settingsStyles.rowHint}>
                {t("settings.integrations.commandLine.description")}
              </Text>
            </View>
            {status?.installed ? (
              <View style={styles.installedLabel}>
                <ThemedCheck size={14} uniProps={mutedColorMapping} />
                <Text style={styles.mutedText}>{t("settings.integrations.actions.installed")}</Text>
              </View>
            ) : (
              <Button variant="outline" size="sm" onPress={install} disabled={isInstalling}>
                {isInstalling
                  ? t("settings.integrations.actions.installing")
                  : t("settings.integrations.actions.install")}
              </Button>
            )}
          </View>
        </View>
      </SettingsSection>
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  rowTitleRow: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  installedLabel: { flexDirection: "row", alignItems: "center", gap: 4 },
  mutedText: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.base },
  command: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    marginTop: theme.spacing[1],
    fontFamily: theme.fontFamily.mono,
  },
}));
