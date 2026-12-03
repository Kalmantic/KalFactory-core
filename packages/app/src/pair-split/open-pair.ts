import {
  findPaneContainingTab,
  type createWorkspaceLayoutStore,
} from "@/stores/workspace-layout-store";

type LayoutStore = ReturnType<typeof createWorkspaceLayoutStore>;
import { workspaceTabAgentId } from "./tab-agent";

function agentTabId(store: LayoutStore, workspaceKey: string, agentId: string): string | null {
  const tab = store
    .getState()
    .getWorkspaceTabs(workspaceKey)
    .find((candidate) => workspaceTabAgentId(candidate.target) === agentId);
  return tab?.tabId ?? null;
}

/**
 * Puts a pair on screen: the left agent stays where it is and the right agent opens in a pane
 * beside it. Where panes cannot split (phones and native, which show one pane), both agents are
 * opened as tabs and the pair bar switches between them. Returns false when the left agent's
 * tab could not be opened.
 */
export function openPairInLayout(
  store: LayoutStore,
  input: { workspaceKey: string; leftAgentId: string; rightAgentId: string; sideBySide: boolean },
): boolean {
  const { workspaceKey, leftAgentId, rightAgentId } = input;
  const state = store.getState();
  const rightTarget = state
    .getWorkspaceTabs(workspaceKey)
    .find((tab) => workspaceTabAgentId(tab.target) === rightAgentId)?.target ?? {
    kind: "agent" as const,
    agentId: rightAgentId,
  };
  const leftTabId =
    agentTabId(store, workspaceKey, leftAgentId) ??
    state.openTab({
      workspaceKey,
      target: { kind: "agent", agentId: leftAgentId },
      intent: "reveal",
    });
  if (!leftTabId) return false;
  if (!input.sideBySide) {
    state.openTab({
      workspaceKey,
      target: rightTarget,
      intent: "background",
    });
    return true;
  }
  const root = store.getState().layoutByWorkspace[workspaceKey]?.root;
  const leftPane = root ? findPaneContainingTab(root, leftTabId) : null;
  if (!root || !leftPane) return false;
  const rightTabId = agentTabId(store, workspaceKey, rightAgentId);
  const rightPane = rightTabId ? findPaneContainingTab(root, rightTabId) : null;
  // Already in a pane of its own that is on screen: the two are side by side as they are.
  if (rightTabId && rightPane && rightPane.id !== leftPane.id && !rightPane.hidden) {
    store.getState().focusTab(workspaceKey, rightTabId);
    store.getState().focusTab(workspaceKey, leftTabId);
    return true;
  }
  const newPaneId = store
    .getState()
    .splitPaneEmpty(workspaceKey, { targetPaneId: leftPane.id, position: "right" });
  // A layout already split as deep as it goes cannot take another pane: open it as a tab.
  store.getState().openTab({
    workspaceKey,
    target: rightTarget,
    intent: "reveal",
    ...(newPaneId ? { placement: { mode: "pane" as const, paneId: newPaneId } } : {}),
  });
  // The first agent may sit behind another tab of its pane: bring it to the front, so the two
  // panes show the pair.
  store.getState().focusTab(workspaceKey, leftTabId);
  return true;
}
