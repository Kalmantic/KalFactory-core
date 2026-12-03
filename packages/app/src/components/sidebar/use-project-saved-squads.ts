import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { SidebarProjectEntry } from "@/hooks/sidebar-workspaces-view-model";
import { useInstalledPlugins } from "@/plugins/registry";
import { getHostRuntimeStore } from "@/runtime/host-runtime";

import { parseProjectSavedSquads, type ProjectSavedSquad } from "./project-saved-squads";

/** Read-only inventory; opening a project never prepares or starts a Factory. */
export function useProjectSavedSquads(project: SidebarProjectEntry) {
  const plugins = useInstalledPlugins();
  const hostKey = JSON.stringify(
    project.hosts
      .map(({ serverId, projectId }) => ({
        serverId,
        projectId,
        workspaceId: project.workspaces.find((workspace) => workspace.serverId === serverId)
          ?.workspaceId,
      }))
      .filter(
        (host) =>
          host.workspaceId &&
          plugins.some(
            (plugin) => plugin.id === "software-factory" && plugin.serverId === host.serverId,
          ),
      ),
  );
  const hosts = useMemo(
    () =>
      JSON.parse(hostKey) as Array<{ serverId: string; projectId: string; workspaceId: string }>,
    [hostKey],
  );
  const runtime = getHostRuntimeStore();
  const subscribe = useCallback((notify: () => void) => runtime.subscribeAll(notify), [runtime]);
  const version = useCallback(() => runtime.getVersion(), [runtime]);
  const runtimeVersion = useSyncExternalStore(subscribe, version, version);
  const [state, setState] = useState<{
    scope: string;
    squads: ProjectSavedSquad[];
    unavailable: boolean;
  }>({
    scope: "",
    squads: [],
    unavailable: false,
  });
  useEffect(() => {
    let cancelled = false;
    let reading = false;
    const tick = async () => {
      if (reading || cancelled) return;
      reading = true;
      try {
        const results = await Promise.all(
          hosts.map(async (host) => {
            const snapshot = runtime.getSnapshot(host.serverId);
            if (!snapshot || snapshot.connectionStatus !== "online" || !snapshot.client)
              return null;
            try {
              const output = await snapshot.client.invokePluginRpc(
                "software-factory",
                "factory.template.list",
                {},
              );
              if (runtime.getSnapshot(host.serverId)?.connectionEpoch !== snapshot.connectionEpoch)
                return null;
              return parseProjectSavedSquads(
                output,
                host.serverId,
                host.projectId,
                host.workspaceId,
              );
            } catch {
              return null;
            }
          }),
        );
        if (!cancelled)
          setState({
            scope: hostKey,
            squads: results.flatMap((result) => result ?? []),
            unavailable: results.some((result) => result === null),
          });
      } finally {
        reading = false;
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [hostKey, hosts, runtime, runtimeVersion]);
  return state.scope === hostKey ? state : { squads: [], unavailable: false };
}
