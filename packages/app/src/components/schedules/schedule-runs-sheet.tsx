import { useCallback, useMemo, type ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { ScheduleRun, ScheduleSummary } from "@openkals/protocol/schedule/types";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { StatusBadge } from "@/components/ui/status-badge";
import { useScheduleRuns } from "@/hooks/use-schedule-runs";
import { presentScheduleRun, sortScheduleRunsNewestFirst } from "@/schedules/schedule-run-history";
import { settingsStyles } from "@/styles/settings";
import { resolveScheduleTitle } from "@/utils/schedule-format";
import { formatTimeAgo } from "@/utils/time";

export interface ScheduleRunsSheetProps {
  schedule: (ScheduleSummary & { serverId: string }) | null;
  visible: boolean;
  onClose: () => void;
}

export function ScheduleRunsSheet({
  schedule,
  visible,
  onClose,
}: ScheduleRunsSheetProps): ReactElement | null {
  if (!schedule) {
    return null;
  }
  return <OpenScheduleRunsSheet schedule={schedule} visible={visible} onClose={onClose} />;
}

function OpenScheduleRunsSheet({
  schedule,
  visible,
  onClose,
}: {
  schedule: ScheduleSummary & { serverId: string };
  visible: boolean;
  onClose: () => void;
}): ReactElement {
  const query = useScheduleRuns({
    serverId: schedule.serverId,
    scheduleId: schedule.id,
    enabled: visible,
  });
  const runs = useMemo(() => sortScheduleRunsNewestFirst(query.runs), [query.runs]);
  const header = useMemo<SheetHeader>(
    () => ({ title: "Previous runs", subtitle: resolveScheduleTitle(schedule) }),
    [schedule],
  );
  const handleRetry = useCallback(() => {
    void query.refetch();
  }, [query]);

  let content: ReactElement;
  if (query.isLoading) {
    content = (
      <View style={styles.centered} testID="schedule-runs-loading">
        <LoadingSpinner size="large" color={styles.spinner.color} />
      </View>
    );
  } else if (query.isError) {
    content = (
      <Alert
        variant="error"
        title="Unable to load previous runs"
        description={query.error?.message}
        testID="schedule-runs-error"
      >
        <Button
          variant="outline"
          size="sm"
          onPress={handleRetry}
          loading={query.isRefetching}
          testID="schedule-runs-retry"
        >
          Try again
        </Button>
      </Alert>
    );
  } else if (runs.length === 0) {
    content = (
      <View style={styles.centered} testID="schedule-runs-empty">
        <Text style={styles.emptyText}>No runs yet</Text>
      </View>
    );
  } else {
    content = (
      <View style={settingsStyles.card} testID="schedule-runs-list">
        {runs.map((run, index) => (
          <ScheduleRunRow key={run.id} run={run} isFirst={index === 0} />
        ))}
      </View>
    );
  }

  return (
    <AdaptiveModalSheet
      header={header}
      visible={visible}
      onClose={onClose}
      testID="schedule-runs-sheet"
    >
      {content}
    </AdaptiveModalSheet>
  );
}

function ScheduleRunRow({ run, isFirst }: { run: ScheduleRun; isFirst: boolean }): ReactElement {
  const presentation = presentScheduleRun(run);
  return (
    <View
      style={[settingsStyles.row, styles.runRow, !isFirst && settingsStyles.rowBorder]}
      testID={`schedule-run-${run.id}`}
    >
      <View style={styles.runCopy}>
        <Text style={settingsStyles.rowTitle}>
          Started {formatTimeAgo(new Date(run.startedAt))}
        </Text>
        <Text style={settingsStyles.rowHint} numberOfLines={3}>
          {presentation.detail}
        </Text>
      </View>
      <StatusBadge label={presentation.label} variant={presentation.variant} />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  centered: {
    minHeight: 160,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  runRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[3],
  },
  runCopy: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  spinner: {
    color: theme.colors.foregroundMuted,
  },
}));
