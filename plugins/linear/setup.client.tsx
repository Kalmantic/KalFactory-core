import React, { useCallback, useMemo } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRpc, type PluginSurfaceProps } from "@openkals/plugin";
import {
  checkConnectionRpc,
  connectionStatusRpc,
  linearErrorMessages,
  type LinearConnectionStatus,
} from "./contracts.shared";

function configurationMessage(status: LinearConnectionStatus | undefined, failed: boolean): string {
  if (failed) return "Could not read configuration on this host. Refresh to retry.";
  if (!status) return "Reading local configuration…";
  const messages = {
    not_configured: "Not configured on this host.",
    invalid_configuration: "The environment value is invalid on this host.",
    configured: "Configured from this host's environment. Connection not implied.",
  };
  return messages[status.status];
}

export function LinearSetup(props: PluginSurfaceProps) {
  return <HostLinearSetup key={props.host.id} {...props} />;
}

function HostLinearSetup({ host, theme, layout }: PluginSurfaceProps) {
  const readStatus = useRpc(connectionStatusRpc);
  const checkConnection = useRpc(checkConnectionRpc);
  const configuration = useQuery({
    queryKey: ["linear", "configuration", host.id],
    queryFn: () => readStatus({}),
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const check = useMutation({
    mutationKey: ["linear", "check", host.id],
    mutationFn: () => checkConnection({}),
    retry: false,
  });
  const { refetch } = configuration;
  const { mutate } = check;
  const refresh = useCallback(() => {
    void refetch();
  }, [refetch]);
  const runCheck = useCallback(() => {
    mutate();
  }, [mutate]);
  const styles = useMemo(() => {
    const base = theme.typography?.baseSize ?? 14;
    const ui = {
      fontFamily: theme.typography?.uiFamily,
      fontSize: base,
      lineHeight: base * 1.55,
      color: theme.colors.foreground,
    };
    return {
      root: { flex: 1, backgroundColor: theme.colors.surface0 },
      content: {
        width: "100%" as const,
        maxWidth: 720,
        alignSelf: "center" as const,
        padding: layout.compact ? 16 : 24,
        gap: 20,
      },
      section: { gap: 8 },
      title: { ...ui, fontSize: base * 1.6, lineHeight: base * 2, fontWeight: "500" as const },
      text: ui,
      muted: { ...ui, color: theme.colors.foregroundMuted },
      status: { ...ui, minHeight: base * 1.55 },
      actions: { flexDirection: layout.compact ? ("column" as const) : ("row" as const), gap: 12 },
      button: {
        paddingVertical: 10,
        paddingHorizontal: 14,
        borderRadius: 8,
        backgroundColor: theme.colors.surface1,
      },
      disabledButton: {
        paddingVertical: 10,
        paddingHorizontal: 14,
        borderRadius: 8,
        backgroundColor: theme.colors.surface1,
        opacity: 0.5,
      },
      buttonText: { ...ui, textAlign: "center" as const },
    };
  }, [theme, layout.compact]);
  const statusText = configurationMessage(configuration.data, configuration.isError);
  let checkText = "No connection check performed.";
  if (check.isPending) checkText = "Checking Linear on this host…";
  else if (check.isError)
    checkText = "The connection check could not finish. Try again on this host.";
  else if (check.data?.ok === true) checkText = "The explicit connection check succeeded.";
  else if (check.data?.ok === false) checkText = linearErrorMessages[check.data.error];
  const canCheck =
    configuration.data?.status === "configured" &&
    !configuration.isError &&
    !configuration.isFetching &&
    !check.isPending;
  const checkStyle = canCheck ? styles.button : styles.disabledButton;

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <View style={styles.section}>
        <Text style={styles.title}>Linear</Text>
        <Text style={styles.muted}>Selected host: {host.label}</Text>
        <Text style={styles.status}>{statusText}</Text>
      </View>
      <View style={styles.section}>
        <Text style={styles.text}>
          Set LINEAR_API_KEY in the selected host machine&apos;s daemon launch environment. This
          screen does not accept or store a key.
        </Text>
        <Text style={styles.muted}>
          A running daemon keeps its launch environment. Plugin Reload cannot add a changed
          variable. Apply it on a future normal launch without interrupting running work.
        </Text>
        <Text style={styles.muted}>
          Choose minimum key permissions and team access. The plugin sends only read-only queries;
          the trusted plugin and key are not sandboxed.
        </Text>
      </View>
      <View style={styles.section}>
        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Refresh Linear configuration"
            onPress={refresh}
            disabled={configuration.isFetching}
            style={styles.button}
          >
            <Text style={styles.buttonText}>
              {configuration.isFetching ? "Refreshing…" : "Refresh"}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Check Linear connection on selected host"
            onPress={runCheck}
            disabled={!canCheck}
            style={checkStyle}
          >
            <Text style={styles.buttonText}>
              {check.isPending ? "Checking…" : "Check connection"}
            </Text>
          </Pressable>
        </View>
        <Text style={styles.status}>{checkText}</Text>
      </View>
      <View style={styles.section}>
        <Text style={styles.text}>
          Use “Attach Linear issue” in this host&apos;s composer. Search by identifier, issue URL or
          title, then select a bounded snapshot with descriptions, discussion and related issue
          summaries.
        </Text>
        <Text style={styles.muted}>
          Selection does not send a message or change Linear. Submit explicitly to share the
          snapshot. Starting Factory may write and commit the attached spec in its run repository.
          No issue mutation, polling or background synchronization is performed.
        </Text>
      </View>
    </ScrollView>
  );
}
