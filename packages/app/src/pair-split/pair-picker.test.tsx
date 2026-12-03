/**
 * @vitest-environment jsdom
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => {
  const workspaceKey = "srv:wks";
  const openAgents = ["ada", "lin", "kai", "mo", "ivy", "zed"];
  const tabs = openAgents.map((agentId) => ({
    tabId: `tab-${agentId}`,
    target: { kind: "agent" as const, agentId },
  }));
  const agents = new Map(
    openAgents.map((agentId) => [
      agentId,
      { workspaceId: "wks", title: agentId, cwd: "/repo", archivedAt: null },
    ]),
  );
  const layoutState = {
    layoutByWorkspace: { [workspaceKey]: { root: {} } },
    getWorkspaceTabs: () => tabs,
  };
  return { workspaceKey, agents, layoutState };
});

vi.mock("react-native", () => ({
  Pressable: ({
    children,
    onPress,
    testID,
  }: {
    children?: React.ReactNode;
    onPress?: () => void;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} onClick={onPress}>
      {children}
    </button>
  ),
  Text: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <span data-testid={testID}>{children}</span>
  ),
  View: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => ({}) },
  withUnistyles: () => () => null,
}));
vi.mock("lucide-react-native", () => ({ Bot: () => null, Plus: () => null, Unlink: () => null }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options && "name" in options ? `${key}:${String(options.name)}` : key,
  }),
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({ visible, children }: { visible: boolean; children?: React.ReactNode }) =>
    visible ? <div data-testid="pair-picker">{children}</div> : null,
}));
vi.mock("@/constants/layout", () => ({
  supportsDesktopPaneSplits: () => true,
  useIsCompactFormFactor: () => false,
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (select: (state: unknown) => unknown) =>
    select({ sessions: { srv: { agents: fixture.agents } } }),
}));
vi.mock("@/stores/workspace-layout-store", () => {
  const useWorkspaceLayoutStore = (select: (state: unknown) => unknown) =>
    select(fixture.layoutState);
  useWorkspaceLayoutStore.getState = () => fixture.layoutState;
  return { useWorkspaceLayoutStore, findPaneContainingTab: () => null };
});
vi.mock("@/panels/agent-tab-identity", () => ({
  resolveAgentTabLabel: (title: string | null) => title,
}));
vi.mock("./open-pair", () => ({ openPairInLayout: vi.fn(() => true) }));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined),
  },
}));

import { PairPicker } from "./pair-picker";
import { usePairPickerStore } from "./picker-store";
import { usePairSplitStore } from "./store";

const KEY = fixture.workspaceKey;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function openPicker(agentId: string) {
  act(() => usePairPickerStore.getState().open(agentId));
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(<PairPicker serverId="srv" workspaceKey={KEY} />));
}

function byTestId(testID: string) {
  return container!.querySelector(`[data-testid="${testID}"]`);
}

function offeredAgents(): string[] {
  return [...container!.querySelectorAll("[data-testid^='pair-picker-agent-']")].map((element) =>
    element.getAttribute("data-testid")!.replace("pair-picker-agent-", ""),
  );
}

describe("pair picker", () => {
  beforeEach(() => {
    vi.stubGlobal("React", React);
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
      value: true,
      configurable: true,
    });
    usePairSplitStore.setState({ pairs: {}, maxPairsPerWorkspace: 2, pendingDraft: null });
  });

  afterEach(() => {
    if (root) act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
    usePairPickerStore.getState().close();
    vi.unstubAllGlobals();
  });

  it("offers only agents that are not already paired", () => {
    usePairSplitStore.getState().pair(KEY, "ada", "lin");
    openPicker("kai");
    expect(offeredAgents()).toEqual(["mo", "ivy", "zed"]);
    expect(byTestId("pair-picker-new")).not.toBeNull();
    expect(byTestId("pair-picker-limit")).toBeNull();
  });

  it("says the project is at its limit instead of offering a pair", () => {
    const store = usePairSplitStore.getState();
    store.pair(KEY, "ada", "lin");
    store.pair(KEY, "kai", "mo");
    openPicker("ivy");
    expect(byTestId("pair-picker-limit")?.textContent).toBe("pairSplit.picker.limitReached");
    expect(offeredAgents()).toEqual([]);
    expect(byTestId("pair-picker-new")).toBeNull();
  });

  it("offers a third pair once the setting allows it", () => {
    const store = usePairSplitStore.getState();
    store.pair(KEY, "ada", "lin");
    store.pair(KEY, "kai", "mo");
    store.setMaxPairsPerWorkspace(3);
    openPicker("ivy");
    expect(byTestId("pair-picker-limit")).toBeNull();
    act(() => (byTestId("pair-picker-agent-zed") as HTMLButtonElement).click());
    expect(usePairSplitStore.getState().pairs[KEY]).toHaveLength(3);
  });

  it("offers a paired agent only its unpair, which leaves the other pair alone", () => {
    const store = usePairSplitStore.getState();
    store.pair(KEY, "ada", "lin");
    store.pair(KEY, "kai", "mo");
    openPicker("mo");
    expect(offeredAgents()).toEqual([]);
    expect(byTestId("pair-picker-new")).toBeNull();
    expect(byTestId("pair-picker-limit")).toBeNull();
    act(() => (byTestId("pair-picker-unpair") as HTMLButtonElement).click());
    expect(usePairSplitStore.getState().pairs[KEY]).toEqual([
      { left: "ada", right: "lin", color: 0 },
    ]);
  });
});
