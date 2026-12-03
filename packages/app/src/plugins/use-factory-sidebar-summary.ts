import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useInstalledPlugins } from "@/plugins/registry";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import {
  factorySidebarCapableHostIds,
  factorySidebarCounts,
  parseFactorySidebarSummary,
  sortFactorySidebarRows,
  type FactorySidebarHostSummary,
} from "@/utils/factory-sidebar-summary";

const FACTORY_PLUGIN_ID = "software-factory";
const POLL_MS = 30_000;
const EMPTY_HOST_IDS = [] as const;

interface SummaryWithConnection {
  summary: FactorySidebarHostSummary;
  connectionEpoch: number;
}

function unavailable(serverId: string): FactorySidebarHostSummary {
  return { serverId, coverage: "unavailable", rows: [], errorCount: 1 };
}

/** Factory-owned read-only inventory. Missing hosts remain unknown, never a zero count. */
export function useFactorySidebarSummary(
  enabled = true,
  selectedHostIds: readonly string[] = EMPTY_HOST_IDS,
) {
  const plugins = useInstalledPlugins();
  const factoryHostIds = useMemo(
    () => factorySidebarCapableHostIds(plugins, selectedHostIds),
    [plugins, selectedHostIds],
  );
  const [received, setReceived] = useState<Map<string, SummaryWithConnection>>(() => new Map());
  const runtime = getHostRuntimeStore();
  const subscribeRuntime = useCallback(
    (notify: () => void) => runtime.subscribeAll(notify),
    [runtime],
  );
  const getRuntimeVersion = useCallback(() => runtime.getVersion(), [runtime]);
  const runtimeVersion = useSyncExternalStore(
    subscribeRuntime,
    getRuntimeVersion,
    getRuntimeVersion,
  );

  const summaries = useMemo(() => {
    void runtimeVersion;
    return factoryHostIds.map((serverId) => {
      const snapshot = runtime.getSnapshot(serverId);
      const saved = received.get(serverId);
      return snapshot?.connectionStatus === "online" &&
        saved?.connectionEpoch === snapshot.connectionEpoch
        ? saved.summary
        : unavailable(serverId);
    });
  }, [factoryHostIds, received, runtime, runtimeVersion]);

  useEffect(() => {
    if (!enabled || factoryHostIds.length === 0) {
      setReceived(new Map());
      return;
    }
    let cancelled = false;
    let reading = false;
    const tick = async () => {
      if (reading || cancelled) return;
      reading = true;
      try {
        const next = await Promise.all(
          factoryHostIds.map(async (serverId) => {
            const snapshot = runtime.getSnapshot(serverId);
            const client = snapshot?.connectionStatus === "online" ? snapshot.client : null;
            if (!client || !snapshot) return null;
            try {
              const output = await client.invokePluginRpc(
                FACTORY_PLUGIN_ID,
                "factory.sidebar.summary",
                {},
              );
              return {
                summary: parseFactorySidebarSummary(output, serverId),
                connectionEpoch: snapshot.connectionEpoch,
              };
            } catch {
              return { summary: unavailable(serverId), connectionEpoch: snapshot.connectionEpoch };
            }
          }),
        );
        if (!cancelled) {
          setReceived(
            new Map(next.flatMap((item, index) => (item ? [[factoryHostIds[index]!, item]] : []))),
          );
        }
      } finally {
        reading = false;
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [enabled, factoryHostIds, runtime]);

  return {
    available: factoryHostIds.length > 0,
    summaries,
    rows: sortFactorySidebarRows(summaries.flatMap((summary) => summary.rows)),
    counts: factorySidebarCounts(summaries),
  };
}
