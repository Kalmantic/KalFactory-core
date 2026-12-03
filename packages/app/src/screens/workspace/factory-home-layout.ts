import { FACTORY_WORKSPACE_PANEL_ID } from "@/utils/factory-owned-agent";
import type { WorkspaceTab, WorkspaceTabTarget } from "@/workspace-tabs/model";

export interface FactoryHomePanel {
  pluginId: string;
  panelId: string;
}

export interface FactoryHomeLayoutAction {
  close: Array<{ tabId: string; agentId: string }>;
  openHome: "reveal" | "background" | null;
  focusTabId: string | null;
}

export function isFactoryHomeTab(target: WorkspaceTabTarget, home: FactoryHomePanel): boolean {
  return (
    target.kind === "plugin" &&
    target.context === "workspace" &&
    target.pluginId === home.pluginId &&
    target.panelId === home.panelId
  );
}

export function shouldRevealFactoryHome(focusedTarget: WorkspaceTabTarget | null): boolean {
  if (!focusedTarget || focusedTarget.kind === "agent") {
    return false;
  }
  return focusedTarget.kind === "plugin" && focusedTarget.panelId === FACTORY_WORKSPACE_PANEL_ID;
}

export function factoryAgentTabsToClose(input: {
  tabs: readonly WorkspaceTab[];
  factoryOwnedAgentIds: ReadonlySet<string>;
  pinnedAgentIds: ReadonlySet<string>;
  focusedAgentId?: string | null;
}): Array<{ tabId: string; agentId: string }> {
  const closing: Array<{ tabId: string; agentId: string }> = [];
  for (const tab of input.tabs) {
    if (tab.target.kind !== "agent") {
      continue;
    }
    const agentId = tab.target.agentId;
    if (!input.factoryOwnedAgentIds.has(agentId)) {
      continue;
    }
    if (input.pinnedAgentIds.has(agentId)) {
      continue;
    }
    if (agentId === input.focusedAgentId) {
      continue;
    }
    closing.push({ tabId: tab.tabId, agentId });
  }
  return closing;
}

function layoutAction(
  close: Array<{ tabId: string; agentId: string }>,
  openHome: "reveal" | "background" | null,
  focusTabId: string | null,
): FactoryHomeLayoutAction {
  return { close, openHome, focusTabId };
}

export function nextFactoryHomeLayoutAction(input: {
  isFactoryHomeWorkspace: boolean;
  home: FactoryHomePanel | null;
  tabs: readonly WorkspaceTab[];
  focusedTarget: WorkspaceTabTarget | null;
  pinnedAgentIds: ReadonlySet<string>;
  factoryOwnedAgentIds: ReadonlySet<string>;
}): FactoryHomeLayoutAction {
  if (!input.isFactoryHomeWorkspace || !input.home) {
    return { close: [], openHome: null, focusTabId: null };
  }
  const home = input.home;
  const focusedAgentId = input.focusedTarget?.kind === "agent" ? input.focusedTarget.agentId : null;
  const onFloor = input.focusedTarget !== null && isFactoryHomeTab(input.focusedTarget, home);
  const inspectingAgent = Boolean(focusedAgentId);
  const close =
    onFloor || inspectingAgent ? factoryAgentTabsToClose({ ...input, focusedAgentId }) : [];
  const homeTab = input.tabs.find((tab) => isFactoryHomeTab(tab.target, home));
  if (!homeTab) {
    // A cold route has no user layout to preserve. Otherwise only add the
    // supporting home tab behind an explicitly focused Factory agent.
    let openHome: FactoryHomeLayoutAction["openHome"] = null;
    if (focusedAgentId) {
      openHome = "background";
    } else if (input.tabs.length === 0) {
      openHome = "reveal";
    }
    return layoutAction(close, openHome, null);
  }
  return layoutAction(close, null, null);
}
