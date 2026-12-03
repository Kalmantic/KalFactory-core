import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@react-native-async-storage/async-storage", () => {
  const storage = new Map<string, string>();
  return {
    default: {
      getItem: vi.fn(async (key: string) => storage.get(key) ?? null),
      setItem: vi.fn(async (key: string, value: string) => void storage.set(key, value)),
      removeItem: vi.fn(async (key: string) => void storage.delete(key)),
      clear: vi.fn(async () => storage.clear()),
    },
  };
});

import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  collectAllPanes,
  createWorkspaceLayoutStore,
  findPaneContainingTab,
} from "@/stores/workspace-layout-store";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { openPairInLayout } from "./open-pair";

const KEY = buildWorkspaceTabPersistenceKey({ serverId: "srv", workspaceId: "wks" })!;

function agentPaneIds(store: ReturnType<typeof createWorkspaceLayoutStore>) {
  const root = store.getState().layoutByWorkspace[KEY]!.root;
  const tabs = store.getState().getWorkspaceTabs(KEY);
  return Object.fromEntries(
    tabs
      .filter((tab) => tab.target.kind === "agent")
      .map((tab) => [
        tab.target.kind === "agent" ? tab.target.agentId : "",
        findPaneContainingTab(root, tab.tabId)?.id ?? null,
      ]),
  );
}

describe("opening a pair", () => {
  let store: ReturnType<typeof createWorkspaceLayoutStore>;
  beforeEach(async () => {
    // Layout stores share one saved blob and load it after they are made: start from none.
    await AsyncStorage.clear();
    store = createWorkspaceLayoutStore();
    await store.persist.rehydrate();
    store.getState().openTab({
      workspaceKey: KEY,
      target: { kind: "agent", agentId: "ada" },
      intent: "reveal",
    });
  });

  it("opens the second agent in a new pane beside the first", () => {
    const visibleBefore = collectAllPanes(store.getState().layoutByWorkspace[KEY]!.root).filter(
      (pane) => !pane.hidden,
    ).length;
    expect(
      openPairInLayout(store, {
        workspaceKey: KEY,
        leftAgentId: "ada",
        rightAgentId: "lin",
        sideBySide: true,
      }),
    ).toBe(true);
    const panes = agentPaneIds(store);
    expect(panes.ada).toBeTruthy();
    expect(panes.lin).toBeTruthy();
    expect(panes.lin).not.toBe(panes.ada);
    const visibleAfter = collectAllPanes(store.getState().layoutByWorkspace[KEY]!.root).filter(
      (pane) => !pane.hidden,
    ).length;
    expect(visibleAfter).toBe(visibleBefore + 1);
  });

  it("moves an agent already open as a tab next to the first, into its own pane", () => {
    store.getState().openTab({
      workspaceKey: KEY,
      target: { kind: "agent", agentId: "lin" },
      intent: "reveal",
    });
    expect(agentPaneIds(store).lin).toBe(agentPaneIds(store).ada);
    openPairInLayout(store, {
      workspaceKey: KEY,
      leftAgentId: "ada",
      rightAgentId: "lin",
      sideBySide: true,
    });
    expect(agentPaneIds(store).lin).not.toBe(agentPaneIds(store).ada);
    expect(
      store
        .getState()
        .getWorkspaceTabs(KEY)
        .filter((tab) => tab.target.kind === "agent"),
    ).toHaveLength(2);
  });

  it("leaves two agents that already sit side by side where they are", () => {
    openPairInLayout(store, {
      workspaceKey: KEY,
      leftAgentId: "ada",
      rightAgentId: "lin",
      sideBySide: true,
    });
    const before = agentPaneIds(store);
    const panesBefore = collectAllPanes(store.getState().layoutByWorkspace[KEY]!.root).length;
    openPairInLayout(store, {
      workspaceKey: KEY,
      leftAgentId: "ada",
      rightAgentId: "lin",
      sideBySide: true,
    });
    expect(agentPaneIds(store)).toEqual(before);
    expect(collectAllPanes(store.getState().layoutByWorkspace[KEY]!.root)).toHaveLength(
      panesBefore,
    );
  });

  it("brings the first agent to the front of its pane when another tab was showing", () => {
    store.getState().openTab({
      workspaceKey: KEY,
      target: { kind: "draft", draftId: "draft_1" },
      intent: "new",
    });
    openPairInLayout(store, {
      workspaceKey: KEY,
      leftAgentId: "ada",
      rightAgentId: "lin",
      sideBySide: true,
    });
    const state = store.getState();
    const root = state.layoutByWorkspace[KEY]!.root;
    const adaTab = state
      .getWorkspaceTabs(KEY)
      .find((tab) => tab.target.kind === "agent" && tab.target.agentId === "ada")!;
    expect(findPaneContainingTab(root, adaTab.tabId)?.focusedTabId).toBe(adaTab.tabId);
  });

  it("on a phone, opens both as tabs of the one pane", () => {
    openPairInLayout(store, {
      workspaceKey: KEY,
      leftAgentId: "ada",
      rightAgentId: "lin",
      sideBySide: false,
    });
    const panes = agentPaneIds(store);
    expect(panes.lin).toBe(panes.ada);
  });
  it.each([false, true])(
    "reuses named coworker tabs, including their run context, with split=%s",
    (sideBySide) => {
      const target = (agentId: string, name: string) => ({
        kind: "plugin" as const,
        pluginId: "software-factory",
        panelId: "ai-coworker",
        context: "workspace" as const,
        panelContext: {
          view: "run",
          resourceId: `run:${agentId}`,
          runId: `run-${agentId}`,
          agentId,
          presentation: { title: name, subtitle: "Role" },
        },
      });
      const left = store
        .getState()
        .openTab({ workspaceKey: KEY, target: target("boris", "Boris Cherny"), intent: "new" });
      const right = store
        .getState()
        .openTab({ workspaceKey: KEY, target: target("julie", "Julie Zhuo"), intent: "new" });
      const before = store.getState().getWorkspaceTabs(KEY);
      expect(
        openPairInLayout(store, {
          workspaceKey: KEY,
          leftAgentId: "boris",
          rightAgentId: "julie",
          sideBySide,
        }),
      ).toBe(true);
      const tabs = store.getState().getWorkspaceTabs(KEY);
      expect(tabs).toHaveLength(before.length);
      expect(tabs.find((tab) => tab.tabId === left)?.target).toEqual(
        target("boris", "Boris Cherny"),
      );
      expect(tabs.find((tab) => tab.tabId === right)?.target).toEqual(
        target("julie", "Julie Zhuo"),
      );
      const tree = store.getState().layoutByWorkspace[KEY]!.root;
      const leftPane = findPaneContainingTab(tree, left!);
      const rightPane = findPaneContainingTab(tree, right!);
      if (sideBySide) expect(leftPane?.id).not.toBe(rightPane?.id);
      else expect(leftPane?.id).toBe(rightPane?.id);
    },
  );
});
