import { useFetchQuery } from "@/data/query";
import { useSessionStore } from "@/stores/session-store";
import type { ScheduleRun } from "@openkals/protocol/schedule/types";

const EMPTY_RUNS: ScheduleRun[] = [];

export function scheduleRunsQueryKey(serverId: string, scheduleId: string) {
  return ["schedule-runs", serverId, scheduleId] as const;
}

export function useScheduleRuns(input: { serverId: string; scheduleId: string; enabled: boolean }) {
  const query = useFetchQuery({
    queryKey: scheduleRunsQueryKey(input.serverId, input.scheduleId),
    queryFn: async (): Promise<ScheduleRun[]> => {
      const client = useSessionStore.getState().sessions[input.serverId]?.client ?? null;
      if (!client) {
        throw new Error("Host is unavailable");
      }
      const payload = await client.scheduleLogs({ id: input.scheduleId });
      if (payload.error) {
        throw new Error(payload.error);
      }
      return payload.runs;
    },
    dataShape: "list",
    staleTimeMs: 5_000,
    enabled: input.enabled,
  });

  return {
    runs: query.data ?? EMPTY_RUNS,
    isLoading: query.isPending,
    isError: query.isError,
    error: query.error,
    isRefetching: query.isRefetching,
    refetch: query.refetch,
  };
}
