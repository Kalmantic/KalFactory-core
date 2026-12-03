import { describe, expect, it } from "vitest";
import type { WorkspaceTab } from "@/workspace-tabs/model";
import {
  factoryAgentTabsToClose,
  nextFactoryHomeLayoutAction,
  shouldRevealFactoryHome,
} from "./factory-home-layout";

const home = { pluginId: "software-factory", panelId: "factory-floor" };

function agentTab(agentId: string, tabId = `agent_${agentId}`): WorkspaceTab {
  return { tabId, target: { kind: "agent", agentId }, createdAt: 1 };
}

function floorTab(): WorkspaceTab {
  return {
    tabId: "factory",
    target: {
      kind: "plugin",
      pluginId: "software-factory",
      panelId: "factory-floor",
      context: "workspace",
    },
    createdAt: 1,
  };
}

describe("factory home layout", () => {
  it("closes unpinned Factory-owned agent tabs and keeps pinned inspect tabs", () => {
    expect(
      factoryAgentTabsToClose({
        tabs: [
          agentTab("gov"),
          agentTab("inspect"),
          { tabId: "file", target: { kind: "files" }, createdAt: 1 },
        ],
        factoryOwnedAgentIds: new Set(["gov", "inspect"]),
        pinnedAgentIds: new Set(["inspect"]),
      }),
    ).toEqual([{ tabId: "agent_gov", agentId: "gov" }]);
  });

  it("keeps the focused unpinned Factory agent chat", () => {
    expect(
      factoryAgentTabsToClose({
        tabs: [agentTab("gov"), agentTab("design")],
        factoryOwnedAgentIds: new Set(["gov", "design"]),
        pinnedAgentIds: new Set(),
        focusedAgentId: "gov",
      }),
    ).toEqual([{ tabId: "agent_design", agentId: "design" }]);
  });

  it("reveals Floor when the focused tab is Floor, not when a Factory agent is focused", () => {
    expect(shouldRevealFactoryHome(null)).toBe(false);
    expect(shouldRevealFactoryHome({ kind: "agent", agentId: "gov" })).toBe(false);
    expect(shouldRevealFactoryHome({ kind: "files" })).toBe(false);
    expect(shouldRevealFactoryHome({ kind: "draft", draftId: "d1" })).toBe(false);
    expect(
      shouldRevealFactoryHome({
        kind: "plugin",
        pluginId: "software-factory",
        panelId: "factory-floor",
        context: "workspace",
      }),
    ).toBe(true);
  });

  it("opens Floor in the background when a Factory agent chat is focused and Floor is missing", () => {
    expect(
      nextFactoryHomeLayoutAction({
        isFactoryHomeWorkspace: true,
        home,
        tabs: [agentTab("gov")],
        focusedTarget: { kind: "agent", agentId: "gov" },
        pinnedAgentIds: new Set(),
        factoryOwnedAgentIds: new Set(["gov"]),
      }),
    ).toEqual({
      close: [],
      openHome: "background",
      focusTabId: null,
    });
  });

  it("opens Floor for an empty New Factory directory", () => {
    expect(
      nextFactoryHomeLayoutAction({
        isFactoryHomeWorkspace: true,
        home,
        tabs: [],
        focusedTarget: null,
        pinnedAgentIds: new Set(),
        factoryOwnedAgentIds: new Set(),
      }),
    ).toEqual({
      close: [],
      openHome: "reveal",
      focusTabId: null,
    });
  });

  it("does not add a Factory home tab over a nonempty user layout", () => {
    expect(
      nextFactoryHomeLayoutAction({
        isFactoryHomeWorkspace: true,
        home,
        tabs: [{ tabId: "file", target: { kind: "files" }, createdAt: 1 }],
        focusedTarget: { kind: "files" },
        pinnedAgentIds: new Set(),
        factoryOwnedAgentIds: new Set(),
      }),
    ).toEqual({ close: [], openHome: null, focusTabId: null });
  });

  it("does not steal focus from a Factory agent chat when Floor is already open", () => {
    expect(
      nextFactoryHomeLayoutAction({
        isFactoryHomeWorkspace: true,
        home,
        tabs: [
          floorTab(),
          { tabId: "file", target: { kind: "files" }, createdAt: 1 },
          agentTab("gov"),
        ],
        focusedTarget: { kind: "agent", agentId: "gov" },
        pinnedAgentIds: new Set(),
        factoryOwnedAgentIds: new Set(["gov"]),
      }),
    ).toEqual({
      close: [],
      openHome: null,
      focusTabId: null,
    });
  });

  it("closes unpinned Factory agent tabs when Floor is focused", () => {
    expect(
      nextFactoryHomeLayoutAction({
        isFactoryHomeWorkspace: true,
        home,
        tabs: [floorTab(), agentTab("gov")],
        focusedTarget: {
          kind: "plugin",
          pluginId: "software-factory",
          panelId: "factory-floor",
          context: "workspace",
        },
        pinnedAgentIds: new Set(),
        factoryOwnedAgentIds: new Set(["gov"]),
      }),
    ).toEqual({
      close: [{ tabId: "agent_gov", agentId: "gov" }],
      openHome: null,
      focusTabId: null,
    });
  });

  it("preserves a Files tab the user already opened", () => {
    expect(
      nextFactoryHomeLayoutAction({
        isFactoryHomeWorkspace: true,
        home,
        tabs: [floorTab(), { tabId: "file", target: { kind: "files" }, createdAt: 1 }],
        focusedTarget: {
          kind: "plugin",
          pluginId: "software-factory",
          panelId: "factory-floor",
          context: "workspace",
        },
        pinnedAgentIds: new Set(),
        factoryOwnedAgentIds: new Set(["gov"]),
      }),
    ).toEqual({ close: [], openHome: null, focusTabId: null });
  });

  it("does not steal Inspect when focus has not settled yet", () => {
    expect(
      nextFactoryHomeLayoutAction({
        isFactoryHomeWorkspace: true,
        home,
        tabs: [floorTab(), agentTab("gov")],
        focusedTarget: null,
        pinnedAgentIds: new Set(),
        factoryOwnedAgentIds: new Set(["gov"]),
      }),
    ).toEqual({
      close: [],
      openHome: null,
      focusTabId: null,
    });
  });

  it("does not close an Inspect chat when Files is focused", () => {
    expect(
      nextFactoryHomeLayoutAction({
        isFactoryHomeWorkspace: true,
        home,
        tabs: [
          floorTab(),
          { tabId: "file", target: { kind: "files" }, createdAt: 1 },
          agentTab("gov"),
        ],
        focusedTarget: { kind: "files" },
        pinnedAgentIds: new Set(),
        factoryOwnedAgentIds: new Set(["gov"]),
      }),
    ).toEqual({ close: [], openHome: null, focusTabId: null });
  });
});
