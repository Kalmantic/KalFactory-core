import { router, usePathname, type Href } from "expo-router";
import { useCallback } from "react";
import { useInstalledPlugin, useInstalledPlugins } from "@/plugins/registry";
import { hostIdFromPathname } from "@/plugins/routes";
import type { RunMode } from "./run-mode";
import { FACTORY_PLUGIN_ID } from "./factory-run-launch";
import { buildRunModeChatRoute } from "./run-mode-route";

/** A Factory or PR run needs the Factory plugin on the chat's host. */
export function useHostHasFactory(serverId: string): boolean {
  return useInstalledPlugin(serverId, FACTORY_PLUGIN_ID) !== null;
}

/** The host that would take a Factory run from here, or null when none has Factory. */
export function useFactoryHostId(): string | null {
  const plugins = useInstalledPlugins();
  const currentHostId = hostIdFromPathname(usePathname());
  const factoryHosts = plugins
    .filter((plugin) => plugin.id === FACTORY_PLUGIN_ID)
    .map((plugin) => plugin.serverId);
  if (currentHostId && factoryHosts.includes(currentHostId)) return currentHostId;
  return factoryHosts[0] ?? null;
}

export function useOpenRunModeChat(onBeforeNavigate?: () => void): (mode: RunMode) => void {
  const factoryHostId = useFactoryHostId();
  const currentHostId = hostIdFromPathname(usePathname());
  return useCallback(
    (mode: RunMode) => {
      onBeforeNavigate?.();
      const serverId = mode === "agent" ? currentHostId : factoryHostId;
      router.push(buildRunModeChatRoute(serverId, mode) as Href);
    },
    [currentHostId, factoryHostId, onBeforeNavigate],
  );
}
