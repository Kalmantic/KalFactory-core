import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import {
  type ArchiveAgentFailure,
  useArchiveAgent,
  useArchiveAgentFailure,
} from "@/hooks/use-archive-agent";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

export function ArchiveAgentFailureAlert({
  serverId,
  agentId,
  failure,
}: {
  serverId: string;
  agentId: string;
  failure?: ArchiveAgentFailure | null;
}) {
  const { t } = useTranslation();
  const input = useMemo(() => ({ serverId, agentId }), [serverId, agentId]);
  const observedFailure = useArchiveAgentFailure(input);
  const [checkFailed, setCheckFailed] = useState(false);
  const {
    retryArchiveAgent,
    checkArchiveAgentStatus,
    dismissArchiveAgentFailure,
    isArchivingAgent,
  } = useArchiveAgent();
  const retry = useCallback(() => {
    setCheckFailed(false);
    void retryArchiveAgent(input).catch(() => setCheckFailed(true));
  }, [input, retryArchiveAgent]);
  const dismiss = useCallback(() => {
    setCheckFailed(false);
    dismissArchiveAgentFailure(input);
  }, [dismissArchiveAgentFailure, input]);
  const checkStatus = useCallback(() => {
    setCheckFailed(false);
    void checkArchiveAgentStatus(input).catch(() => setCheckFailed(true));
  }, [checkArchiveAgentStatus, input]);
  const state = failure ?? observedFailure;
  useEffect(() => {
    setCheckFailed(false);
  }, [state]);
  if (!state) return null;
  let descriptionKey:
    | "agentList.archiveFailure.checkFailed"
    | "agentList.archiveFailure.refusedDescription"
    | "agentList.archiveFailure.unconfirmedDescription"
    | "agentList.archiveFailure.activeAsOfCheckDescription"
    | "agentList.archiveFailure.parentArchivedDescription";
  if (checkFailed) descriptionKey = "agentList.archiveFailure.checkFailed";
  else if (state === "refused_active")
    descriptionKey = "agentList.archiveFailure.refusedDescription";
  else if (state === "parent_archived_unconfirmed")
    descriptionKey = "agentList.archiveFailure.parentArchivedDescription";
  else if (state === "active_unconfirmed")
    descriptionKey = "agentList.archiveFailure.activeAsOfCheckDescription";
  else descriptionKey = "agentList.archiveFailure.unconfirmedDescription";
  let titleKey:
    | "agentList.archiveFailure.refusedTitle"
    | "agentList.archiveFailure.activeAsOfCheckTitle"
    | "agentList.archiveFailure.parentArchivedTitle"
    | "agentList.archiveFailure.unconfirmedTitle";
  if (state === "refused_active") titleKey = "agentList.archiveFailure.refusedTitle";
  else if (state === "parent_archived_unconfirmed")
    titleKey = "agentList.archiveFailure.parentArchivedTitle";
  else if (state === "active_unconfirmed")
    titleKey = "agentList.archiveFailure.activeAsOfCheckTitle";
  else titleKey = "agentList.archiveFailure.unconfirmedTitle";
  return (
    <View style={styles.rail} testID={`archive-agent-failure-${agentId}`}>
      <Alert variant="error" title={t(titleKey)} description={t(descriptionKey)}>
        {state === "refused_active" ? (
          <Button size="sm" variant="secondary" onPress={retry} disabled={isArchivingAgent(input)}>
            {t("common.actions.retry")}
          </Button>
        ) : (
          <Button size="sm" variant="secondary" onPress={checkStatus}>
            {t("agentList.archiveFailure.checkStatus")}
          </Button>
        )}
        {state === "refused_active" ? (
          <Button size="sm" variant="ghost" onPress={dismiss}>
            {t("common.actions.dismiss")}
          </Button>
        ) : null}
      </Alert>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  rail: {
    width: "100%",
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[2],
  },
}));
