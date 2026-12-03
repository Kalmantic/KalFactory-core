import type { PluginAgentPermissionsProps } from "@openkals/plugin";
import { useCallback, useEffect, useMemo } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { PermissionRequestCard } from "@/agent-stream/view";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { useFetchQuery } from "@/data/query";
import { usePaneContext } from "@/panels/pane-context";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { agentPermissionTargetMatches } from "./embedded-agent-permissions.shared";

/** Reuses the conversation's permission UI and RPC; plugins never answer on the user's behalf. */
export function EmbeddedAgentPermissions(props: PluginAgentPermissionsProps) {
  const { serverId } = usePaneContext();
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const active = useRetainedPanelActive();
  const enabled = active && connected && client !== null;
  const query = useFetchQuery({
    queryKey: [
      "host",
      serverId,
      "agent-permissions",
      props.agentId,
      props.workspaceId,
      props.expectedLabels ?? {},
    ],
    queryFn: () => {
      if (!client) throw new Error("Host is offline");
      return client.fetchAgent({ agentId: props.agentId });
    },
    enabled,
    retry: false,
    dataShape: "value",
    staleTimeMs: 0,
  });
  const refetch = query.refetch;
  const retry = useCallback(() => void refetch(), [refetch]);
  const permissions = useMemo(
    () =>
      query.data?.agent.pendingPermissions.map((request) => ({
        key: `${props.agentId}:${request.id}`,
        agentId: props.agentId,
        request,
      })) ?? [],
    [props.agentId, query.data],
  );
  useEffect(() => {
    if (!enabled || !client) return;
    return client.on((event) => {
      if (
        (event.type === "agent_update" ||
          event.type === "agent_permission_request" ||
          event.type === "agent_permission_resolved" ||
          event.type === "agent_deleted") &&
        event.agentId === props.agentId
      )
        void refetch();
    });
  }, [client, enabled, props.agentId, refetch]);

  if (!active) return null;
  if (!connected || !client) return <Alert title={t("agentStream.permission.hostOffline")} />;
  if (query.error) {
    return (
      <View style={styles.content}>
        <Alert variant="error" title={t("agentStream.permission.loadFailed")} />
        <Button
          variant="ghost"
          size="sm"
          disabled={query.isFetching}
          loading={query.isFetching}
          onPress={retry}
        >
          {t("common.actions.retry")}
        </Button>
      </View>
    );
  }
  if (query.isPending) return <Text style={styles.note}>{t("common.loading")}</Text>;
  const agent = query.data?.agent ?? null;
  if (!agentPermissionTargetMatches({ ...props, agent }) || !agent) {
    return <Alert title={t("agentStream.permission.targetChanged")} />;
  }
  if (agent.pendingPermissions.length === 0) {
    return (
      <Text style={styles.note} testID="agent-permissions-empty">
        {t("agentStream.permission.nonePending")}
      </Text>
    );
  }
  return (
    <View style={styles.content} testID="embedded-agent-permissions">
      {permissions.map((permission) => (
        <PermissionRequestCard key={permission.key} client={client} permission={permission} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { gap: theme.spacing[3] },
  note: {
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.base,
  },
}));
