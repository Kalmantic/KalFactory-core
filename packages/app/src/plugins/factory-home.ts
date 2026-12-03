import {
  COWORKER_WORKSPACE_PANEL_ID,
  FACTORY_INTAKE_WORKSPACE_PANEL_ID,
  FACTORY_WORKSPACE_PANEL_ID,
} from "@/utils/factory-owned-agent";

export const FACTORY_PR_WORKSPACE_PANEL_ID = "factory-pr";

export function mountsFactoryFloorComposer(panelId: string): boolean {
  return panelId === FACTORY_WORKSPACE_PANEL_ID || panelId === FACTORY_PR_WORKSPACE_PANEL_ID;
}

interface FactoryPluginCandidate {
  id: string;
  serverId: string;
  workspacePanels: readonly { id: string; context: string }[];
}

function resolveFactoryWorkspacePanel(
  plugins: readonly FactoryPluginCandidate[],
  serverId: string,
  panelId: string,
): { pluginId: string; panelId: string } | null {
  const plugin = plugins.find(
    (candidate) =>
      candidate.serverId === serverId &&
      candidate.workspacePanels.some(
        (panel) => panel.id === panelId && panel.context === "workspace",
      ),
  );
  if (!plugin) {
    return null;
  }
  return { pluginId: plugin.id, panelId };
}

export function resolveFactoryHomePanel(
  plugins: readonly FactoryPluginCandidate[],
  serverId: string,
): { pluginId: string; panelId: string } | null {
  return resolveFactoryWorkspacePanel(plugins, serverId, FACTORY_WORKSPACE_PANEL_ID);
}

export function resolveFactoryIntakePanel(
  plugins: readonly FactoryPluginCandidate[],
  serverId: string,
): { pluginId: string; panelId: string } | null {
  return resolveFactoryWorkspacePanel(plugins, serverId, FACTORY_INTAKE_WORKSPACE_PANEL_ID);
}

export function resolveFactoryPrPanel(
  plugins: readonly FactoryPluginCandidate[],
  serverId: string,
): { pluginId: string; panelId: string } | null {
  return resolveFactoryWorkspacePanel(plugins, serverId, FACTORY_PR_WORKSPACE_PANEL_ID);
}

export interface FactoryWorkspacePanelTarget {
  kind: "plugin";
  pluginId: string;
  panelId: string;
  context: "workspace";
  panelContext?: import("@openkals/plugin").PluginPanelContext;
}

export function resolveFactoryPrTabTarget(
  plugins: readonly FactoryPluginCandidate[],
  serverId: string,
): FactoryWorkspacePanelTarget | null {
  const panel = resolveFactoryPrPanel(plugins, serverId);
  if (!panel) {
    return null;
  }
  return {
    kind: "plugin",
    pluginId: panel.pluginId,
    panelId: panel.panelId,
    context: "workspace",
  };
}

export function resolveCoworkerPanel(plugins: readonly FactoryPluginCandidate[], serverId: string) {
  return resolveFactoryWorkspacePanel(plugins, serverId, COWORKER_WORKSPACE_PANEL_ID);
}
export function resolveCoworkerTabTarget(
  plugins: readonly FactoryPluginCandidate[],
  serverId: string,
): FactoryWorkspacePanelTarget | null {
  const panel = resolveCoworkerPanel(plugins, serverId);
  return panel ? { kind: "plugin", ...panel, context: "workspace" } : null;
}
