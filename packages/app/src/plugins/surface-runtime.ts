import { createopenKalsApi, type openKalsApi } from "@openkals/client";
import type { DaemonClient } from "@openkals/client/internal/daemon-client";

export interface PluginSurfaceRuntime {
  openkals: openKalsApi;
  invoke(method: string, input: unknown): Promise<unknown>;
}

export function createPluginSurfaceRuntime(
  client: DaemonClient | null,
  pluginId: string,
): PluginSurfaceRuntime | null {
  if (!client) return null;
  return {
    openkals: createopenKalsApi(client),
    invoke: (method, input) => client.invokePluginRpc(pluginId, method, input),
  };
}
