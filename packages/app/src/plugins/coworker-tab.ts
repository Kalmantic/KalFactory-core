import { useCallback, useMemo } from "react";
import { generateDraftId } from "@/stores/draft-keys";
import { useInstalledPlugins } from "./registry";
import { resolveCoworkerTabTarget, type FactoryWorkspacePanelTarget } from "./factory-home";
export function useCoworkerOpenAction(
  serverId: string,
  openTarget: (target: FactoryWorkspacePanelTarget) => void,
): (() => void) | null {
  const plugins = useInstalledPlugins();
  const target = useMemo(() => resolveCoworkerTabTarget(plugins, serverId), [plugins, serverId]);
  const open = useCallback(() => {
    if (target)
      openTarget({
        ...target,
        panelContext: { view: "chooser", resourceId: `coworker_${generateDraftId()}` },
      });
  }, [target, openTarget]);
  return target ? open : null;
}
