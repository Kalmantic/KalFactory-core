import { router, usePathname } from "expo-router";
import { useCallback } from "react";
import { getIsElectron } from "@/constants/platform";
import { hostIdFromPathname } from "@/plugins/routes";
import { useHosts } from "@/runtime/host-runtime";
import { buildSettingsHostSectionRoute } from "@/utils/host-routes";

/**
 * Factory Medic lives in the desktop app, beside the daemon it watches, so its entry shows only
 * there. It opens the host's Factory settings, where the Medic section is.
 */
export function useMedicNavigation(): { visible: boolean; active: boolean; open: () => void } {
  const pathname = usePathname();
  const hosts = useHosts();
  const hostId = hostIdFromPathname(pathname) ?? hosts[0]?.serverId ?? null;
  const open = useCallback(() => {
    if (hostId) router.push(buildSettingsHostSectionRoute(hostId, "factory"));
  }, [hostId]);
  return {
    visible: getIsElectron() && hostId !== null,
    active: pathname.startsWith("/settings/hosts/") && pathname.endsWith("/factory"),
    open,
  };
}
