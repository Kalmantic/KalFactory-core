import { useCallback, useMemo, useState } from "react";
import * as Clipboard from "expo-clipboard";
import { useTranslation } from "react-i18next";
import { Platform, Pressable, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { redactAppDiagnosticReport } from "@/diagnostics/app-diagnostic-report";
import { buildHostDiagnosticsReport } from "@/diagnostics/host-diagnostics-copy";
import { useHostRuntimeSnapshot, useHosts, type HostRuntimeSnapshot } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { CODE_SURFACE_DATASET } from "@/styles/code-surface";
import { resolveAppVersion } from "@/utils/app-version";

const CHECKED = { checked: true } as const;
const UNCHECKED = { checked: false } as const;

function errorCodesFromSnapshot(snapshot: HostRuntimeSnapshot | null): readonly string[] | null {
  if (!snapshot) return null;
  return snapshot.lastError ? [snapshot.lastError] : [];
}

export function HostDiagnosticsCopySection({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const hosts = useHosts();
  const [open, setOpen] = useState(false);
  const [includeLogs, setIncludeLogs] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const snapshot = useHostRuntimeSnapshot(serverId);
  const daemonVersion = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.version ?? null,
  );
  const report = useMemo(() => {
    const draft = buildHostDiagnosticsReport({
      appVersion: resolveAppVersion(),
      daemonVersion,
      platform: Platform.OS,
      connectionType: snapshot?.activeConnection?.type ?? null,
      endpoint: snapshot?.activeConnection?.endpoint ?? null,
      providerSummaries: null,
      plugins: null,
      errorCodes: errorCodesFromSnapshot(snapshot),
      workspaceCount: null,
      agentCount: null,
      includeLogs,
      logs: null,
    });
    return redactAppDiagnosticReport(draft, hosts);
  }, [daemonVersion, hosts, includeLogs, snapshot]);
  const header = useMemo<SheetHeader>(
    () => ({ title: t("settings.host.diagnosticsCopy.action") }),
    [t],
  );
  const close = useCallback(() => {
    setOpen(false);
    setIncludeLogs(false);
    setCopied(false);
    setCopyError(null);
  }, []);
  const openSheet = useCallback(() => {
    setCopied(false);
    setCopyError(null);
    setOpen(true);
  }, []);
  const toggleLogs = useCallback(() => {
    setIncludeLogs((current) => !current);
    setCopied(false);
  }, []);
  const copy = useCallback(() => {
    void (async () => {
      try {
        await Clipboard.setStringAsync(report);
        setCopyError(null);
        setCopied(true);
      } catch {
        setCopied(false);
        setCopyError(t("settings.host.diagnosticsCopy.copyFailed"));
      }
    })();
  }, [report, t]);

  return (
    <View style={styles.section}>
      <Button variant="secondary" size="sm" onPress={openSheet} testID="host-diagnostics-copy">
        {t("settings.host.diagnosticsCopy.action")}
      </Button>
      <AdaptiveModalSheet
        header={header}
        visible={open}
        onClose={close}
        testID="host-diagnostics-copy-sheet"
      >
        <Text dataSet={CODE_SURFACE_DATASET} selectable style={styles.line}>
          {report}
        </Text>
        <Text style={styles.warning}>{t("settings.host.diagnosticsCopy.excluded")}</Text>
        <Pressable
          accessibilityRole="checkbox"
          accessibilityState={includeLogs ? CHECKED : UNCHECKED}
          onPress={toggleLogs}
          testID="host-diagnostics-include-logs"
        >
          <Text style={styles.line}>{t("settings.host.diagnosticsCopy.includeLogs")}</Text>
        </Pressable>
        <Text style={styles.warning}>{t("settings.host.diagnosticsCopy.logsWarning")}</Text>
        {copyError ? <Text style={styles.warning}>{copyError}</Text> : null}
        <View style={styles.actions}>
          <Button variant="secondary" size="sm" onPress={close}>
            {t("common.actions.cancel")}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onPress={copy}
            testID="host-diagnostics-copy-report"
          >
            {copied ? t("common.states.copied") : t("settings.host.diagnosticsCopy.action")}
          </Button>
        </View>
      </AdaptiveModalSheet>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  section: {
    alignItems: "flex-start",
    marginTop: theme.spacing[4],
  },
  line: {
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.sm,
  },
  warning: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    marginTop: theme.spacing[2],
  },
  actions: {
    flexDirection: "row",
    gap: theme.spacing[2],
    marginTop: theme.spacing[4],
  },
}));
