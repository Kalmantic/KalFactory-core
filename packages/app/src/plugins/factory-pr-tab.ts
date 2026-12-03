import { useCallback, useMemo } from "react";
import { useInstalledPlugins } from "@/plugins/registry";
import {
  resolveFactoryPrTabTarget,
  type FactoryWorkspacePanelTarget,
} from "@/plugins/factory-home";

export function useFactoryPrOpenAction(
  serverId: string,
  openTarget: (target: FactoryWorkspacePanelTarget) => void,
): (() => void) | null {
  const plugins = useInstalledPlugins();
  const target = useMemo(() => resolveFactoryPrTabTarget(plugins, serverId), [plugins, serverId]);
  const onOpen = useCallback(() => {
    if (!target) {
      return;
    }
    openTarget(target);
  }, [openTarget, target]);
  return target ? onOpen : null;
}
