/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  hostFilters: ["host-b"],
  status: "online",
  connectionEpoch: 1,
  retrying: false,
  hostStates: {} as Record<
    string,
    {
      status: string;
      connectionEpoch: number;
      retrying: boolean;
      probes?: ReadonlyMap<string, { status: string }>;
    }
  >,
  hosts: [{ serverId: "host-b", label: "Build Mac", connections: [{ id: "direct-b" }] }],
  plugins: [] as unknown[],
  openProject: vi.fn(),
  push: vi.fn(),
  retryConnectionNow: vi.fn(),
  setGroupMode: vi.fn(),
  setSearchQuery: vi.fn(),
  clearLabelFilter: vi.fn(),
  clearProjectFilters: vi.fn(),
}));

vi.mock("expo-router", () => ({
  router: { push: fixture.push },
  usePathname: () => "/h/host-a/workspace/workspace-a",
}));

vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init: () => undefined },
  useTranslation: () => ({
    t: (key: string, options?: { hostName?: string }) =>
      key === "workspace.route.hostOffline" ? `${options?.hostName} is offline` : key,
  }),
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: (styles: unknown) => styles },
  withUnistyles: <T,>(component: T) => component,
}));

vi.mock("../sidebar-agent-list-skeleton", () => ({
  SidebarAgentListSkeleton: () => <div data-testid="sidebar-agent-list-skeleton" />,
}));

vi.mock("@/plugins/registry", () => ({
  useInstalledPlugins: () => fixture.plugins,
}));

vi.mock("@/stores/sidebar-view-store", () => ({
  useSidebarViewStore: (
    selector: (state: {
      hostFilters: string[];
      setGroupMode: typeof fixture.setGroupMode;
      clearLabelFilter: typeof fixture.clearLabelFilter;
      clearProjectFilters: typeof fixture.clearProjectFilters;
    }) => unknown,
  ) =>
    selector({
      hostFilters: fixture.hostFilters,
      setGroupMode: fixture.setGroupMode,
      clearLabelFilter: fixture.clearLabelFilter,
      clearProjectFilters: fixture.clearProjectFilters,
    }),
}));

vi.mock("./sidebar-model", () => ({
  useSidebarModel: () => ({ setSearchQuery: fixture.setSearchQuery }),
}));

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    retryConnectionNow: fixture.retryConnectionNow,
    isRetryingConnection: (serverId: string) =>
      fixture.hostStates[serverId]?.retrying ?? fixture.retrying,
  }),
  useHostRuntimeConnectionStatus: () => fixture.status,
  useHostRuntimeSnapshot: (serverId: string) => ({
    connectionStatus: fixture.hostStates[serverId]?.status ?? fixture.status,
    connectionEpoch: fixture.hostStates[serverId]?.connectionEpoch ?? fixture.connectionEpoch,
    probeByConnectionId: fixture.hostStates[serverId]?.probes ?? new Map(),
  }),
  useHostRuntimeConnectionStatuses: () => new Map([["host-b", fixture.status]]),
  useHosts: () => fixture.hosts,
  useHostRuntimeIsRetryingConnection: (serverId: string) =>
    fixture.hostStates[serverId]?.retrying ?? fixture.retrying,
}));

import {
  SidebarAllHostOfflineNotice,
  SidebarAllHostZeroRowsState,
  SidebarHostOfflineNotice,
  SidebarProjectZeroRowsState,
  SidebarStatusNoWorkspacesState,
} from "./empty-states";

describe("SidebarProjectZeroRowsState", () => {
  afterEach(cleanup);

  beforeEach(() => {
    fixture.hostFilters = ["host-b"];
    fixture.status = "online";
    fixture.connectionEpoch = 1;
    fixture.retrying = false;
    fixture.hostStates = {};
    fixture.hosts = [{ serverId: "host-b", label: "Build Mac", connections: [{ id: "direct-b" }] }];
    fixture.plugins = [];
    fixture.openProject.mockReset();
    fixture.push.mockReset();
    fixture.retryConnectionNow.mockReset();
    fixture.retryConnectionNow.mockResolvedValue(undefined);
  });

  it("opens the generic picker on the single selected host when Factory is unavailable there", () => {
    render(<SidebarProjectZeroRowsState onAddProject={fixture.openProject} />);

    fireEvent.click(screen.getByRole("button"));

    expect(fixture.push).not.toHaveBeenCalled();
    expect(fixture.openProject).toHaveBeenCalledWith("host-b");
  });

  it("shows one neutral Retry action instead of a creation fallback when the selected host is offline", () => {
    fixture.status = "offline";
    render(<SidebarProjectZeroRowsState onAddProject={fixture.openProject} />);

    expect(screen.getByTestId("sidebar-host-offline")).toBeTruthy();
    expect(screen.getByText("common.emptyCause.hostOffline.title")).toBeTruthy();
    expect(screen.getByRole("button", { name: "common.actions.retry" })).toBeTruthy();
    expect(screen.queryByText("common.emptyCause.noFactories.title")).toBeNull();
    expect(fixture.openProject).not.toHaveBeenCalled();
    expect(fixture.push).not.toHaveBeenCalled();
  });

  it("keeps Retry pending for one request and retains the offline notice after failure", async () => {
    fixture.status = "offline";
    let finishRetry: (() => void) | null = null;
    fixture.retryConnectionNow.mockImplementation(() => {
      fixture.retrying = true;
      return new Promise<void>((resolve) => {
        finishRetry = resolve;
      });
    });
    const view = render(<SidebarProjectZeroRowsState onAddProject={fixture.openProject} />);

    fireEvent.click(screen.getByRole("button", { name: "common.actions.retry" }));
    view.rerender(<SidebarProjectZeroRowsState onAddProject={fixture.openProject} />);
    expect(screen.getByRole("button", { name: "common.actions.retrying" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(fixture.retryConnectionNow).toHaveBeenCalledExactlyOnceWith("host-b");

    await act(async () => {
      fixture.retrying = false;
      finishRetry?.();
    });
    view.rerender(<SidebarProjectZeroRowsState onAddProject={fixture.openProject} />);
    expect(screen.getByTestId("sidebar-host-offline")).toBeTruthy();
    expect(screen.getByRole("button", { name: "common.actions.retry" })).toBeTruthy();
    expect(screen.queryByText("common.emptyCause.noFactories.title")).toBeNull();
  });

  it("keeps a connecting selected host out of the offline state and fallback action", () => {
    fixture.status = "connecting";
    fixture.connectionEpoch = 0;
    render(<SidebarProjectZeroRowsState onAddProject={fixture.openProject} />);

    expect(screen.getByText("common.connectionStatus.connecting")).toBeTruthy();
    expect(screen.queryByText("common.emptyCause.hostOffline.title")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows loading instead of No Factories or a creation action until the selected online host hydrates", () => {
    const view = render(
      <SidebarProjectZeroRowsState isInitialLoad onAddProject={fixture.openProject} />,
    );

    expect(screen.getByTestId("sidebar-project-loading-state")).toBeTruthy();
    expect(screen.getByRole("progressbar", { name: "common.states.loading" })).toBeTruthy();
    expect(screen.queryByTestId("sidebar-project-empty-state")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();

    view.rerender(
      <SidebarProjectZeroRowsState isInitialLoad={false} onAddProject={fixture.openProject} />,
    );

    expect(screen.queryByTestId("sidebar-project-loading-state")).toBeNull();
    expect(screen.getByTestId("sidebar-project-empty-state")).toBeTruthy();
    expect(screen.getByText("common.emptyCause.noFactories.title")).toBeTruthy();
    expect(screen.getByRole("button")).toBeTruthy();
  });

  it("shows an offline cause without an indefinite loading state", () => {
    fixture.status = "offline";
    render(<SidebarProjectZeroRowsState isInitialLoad onAddProject={fixture.openProject} />);

    expect(screen.queryByTestId("sidebar-project-loading-state")).toBeNull();
    expect(screen.getByTestId("sidebar-host-offline")).toBeTruthy();
    expect(screen.getByRole("button", { name: "common.actions.retry" })).toBeTruthy();
  });

  it("shows loading while the selected host is connecting for the first time", () => {
    fixture.status = "connecting";
    fixture.connectionEpoch = 0;
    render(<SidebarProjectZeroRowsState isInitialLoad onAddProject={fixture.openProject} />);

    expect(screen.getByTestId("sidebar-project-loading-state")).toBeTruthy();
    expect(screen.getByText("common.states.loading")).toBeTruthy();
    expect(screen.queryByTestId("sidebar-project-empty-state")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows Retry when a selected host reconnects after a completed connection epoch", () => {
    fixture.status = "connecting";
    fixture.connectionEpoch = 1;
    render(<SidebarProjectZeroRowsState isInitialLoad onAddProject={fixture.openProject} />);

    expect(screen.getAllByTestId("sidebar-host-offline")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "common.actions.retry" })).toBeTruthy();
    expect(screen.queryByTestId("sidebar-project-loading-state")).toBeNull();
  });

  it("shows the project-mode offline Retry when every first-connection probe has failed", () => {
    fixture.status = "connecting";
    fixture.connectionEpoch = 0;
    fixture.hostStates["host-b"] = {
      status: "connecting",
      connectionEpoch: 0,
      retrying: false,
      probes: new Map([["direct-b", { status: "unavailable" }]]),
    };
    render(<SidebarProjectZeroRowsState isInitialLoad onAddProject={fixture.openProject} />);

    expect(screen.getAllByTestId("sidebar-host-offline")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "common.actions.retry" })).toBeTruthy();
    expect(screen.queryByTestId("sidebar-project-loading-state")).toBeNull();
    expect(screen.queryByTestId("sidebar-project-empty-state")).toBeNull();
  });

  it("keeps the project-mode loading state while another selected-host probe is pending", () => {
    fixture.status = "connecting";
    fixture.connectionEpoch = 0;
    fixture.hosts = [
      {
        serverId: "host-b",
        label: "Build Mac",
        connections: [{ id: "direct-b" }, { id: "relay-b" }],
      },
    ];
    fixture.hostStates["host-b"] = {
      status: "connecting",
      connectionEpoch: 0,
      retrying: false,
      probes: new Map([
        ["direct-b", { status: "unavailable" }],
        ["relay-b", { status: "pending" }],
      ]),
    };
    render(<SidebarProjectZeroRowsState isInitialLoad onAddProject={fixture.openProject} />);

    expect(screen.getByTestId("sidebar-project-loading-state")).toBeTruthy();
    expect(screen.queryByTestId("sidebar-host-offline")).toBeNull();
    expect(screen.queryByTestId("sidebar-project-empty-state")).toBeNull();
  });

  it("keeps loading when the selected host has no configured connections", () => {
    fixture.status = "connecting";
    fixture.connectionEpoch = 0;
    fixture.hosts = [{ serverId: "host-b", label: "Build Mac", connections: [] }];
    fixture.hostStates["host-b"] = {
      status: "connecting",
      connectionEpoch: 0,
      retrying: false,
      probes: new Map([["direct-b", { status: "unavailable" }]]),
    };
    render(<SidebarProjectZeroRowsState isInitialLoad onAddProject={fixture.openProject} />);

    expect(screen.getByTestId("sidebar-project-loading-state")).toBeTruthy();
    expect(screen.queryByTestId("sidebar-host-offline")).toBeNull();
    expect(screen.queryByTestId("sidebar-project-empty-state")).toBeNull();
  });

  it("keeps Retrying visible through a connecting transition, then clears the notice on reconnect", () => {
    fixture.status = "connecting";
    fixture.retrying = true;
    const view = render(
      <SidebarProjectZeroRowsState isInitialLoad onAddProject={fixture.openProject} />,
    );

    expect(screen.getByTestId("sidebar-host-offline")).toBeTruthy();
    expect(screen.getByRole("button", { name: "common.actions.retrying" })).toBeTruthy();
    expect(screen.queryByTestId("sidebar-project-loading-state")).toBeNull();

    fixture.status = "online";
    fixture.retrying = false;
    view.rerender(<SidebarProjectZeroRowsState isInitialLoad onAddProject={fixture.openProject} />);
    expect(screen.queryByTestId("sidebar-host-offline")).toBeNull();
    expect(screen.getByTestId("sidebar-project-loading-state")).toBeTruthy();
  });

  it.each(["idle"])(
    "shows an unavailable cause instead of loading when the selected host is %s",
    (status) => {
      fixture.status = status;
      render(<SidebarProjectZeroRowsState isInitialLoad onAddProject={fixture.openProject} />);

      expect(screen.queryByTestId("sidebar-project-loading-state")).toBeNull();
      expect(screen.getByText("common.errors.daemonUnavailable")).toBeTruthy();
      expect(screen.queryByRole("button")).toBeNull();
    },
  );

  it("keeps an error host retryable instead of claiming the list is empty", () => {
    fixture.status = "error";
    render(<SidebarProjectZeroRowsState isInitialLoad onAddProject={fixture.openProject} />);

    expect(screen.getByTestId("sidebar-host-offline")).toBeTruthy();
    expect(screen.queryByText("common.emptyCause.noFactories.title")).toBeNull();
    expect(screen.getByRole("button", { name: "common.actions.retry" })).toBeTruthy();
  });
});

describe("SidebarAllHostZeroRowsState", () => {
  const hosts = [
    { serverId: "host-a", label: "Build Mac", connections: [{ id: "direct-a" }] },
    { serverId: "host-b", label: "Review Mac", connections: [{ id: "direct-b" }] },
  ];
  const state = () => (
    <SidebarAllHostZeroRowsState
      hosts={hosts}
      isInitialLoad={false}
      onAddProject={fixture.openProject}
    />
  );

  afterEach(cleanup);

  beforeEach(() => {
    fixture.hostFilters = [];
    fixture.hostStates = {
      "host-a": { status: "online", connectionEpoch: 1, retrying: false },
      "host-b": { status: "online", connectionEpoch: 1, retrying: false },
    };
    fixture.openProject.mockReset();
    fixture.push.mockReset();
    fixture.retryConnectionNow.mockReset().mockResolvedValue(undefined);
  });

  it("keeps the existing skeleton during first connection and replaces it with a named cause when a host fails", () => {
    fixture.hostStates["host-a"] = { status: "connecting", connectionEpoch: 0, retrying: false };
    fixture.hostStates["host-b"] = { status: "connecting", connectionEpoch: 0, retrying: false };
    const view = render(
      <SidebarAllHostZeroRowsState
        hosts={hosts}
        isInitialLoad
        onAddProject={fixture.openProject}
      />,
    );
    expect(screen.getByTestId("sidebar-agent-list-skeleton")).toBeTruthy();
    expect(screen.queryByTestId("sidebar-project-empty-state")).toBeNull();

    fixture.hostStates["host-b"] = { status: "error", connectionEpoch: 0, retrying: false };
    view.rerender(
      <SidebarAllHostZeroRowsState
        hosts={hosts}
        isInitialLoad
        onAddProject={fixture.openProject}
      />,
    );
    expect(screen.getByText("Review Mac is offline")).toBeTruthy();
    expect(screen.queryByTestId("sidebar-agent-list-skeleton")).toBeNull();
    expect(screen.queryByTestId("sidebar-project-empty-state")).toBeNull();
    expect(screen.getByRole("button", { name: "common.actions.retry: Review Mac" })).toBeTruthy();
  });

  it("only claims the loaded zero-row list is empty when both hosts are online", () => {
    const view = render(state());
    expect(screen.getByText("common.emptyCause.noFactories.title")).toBeTruthy();
    expect(screen.getByRole("button", { name: "sidebar.actions.addProject" })).toBeTruthy();

    fixture.hostStates["host-b"] = { status: "offline", connectionEpoch: 1, retrying: false };
    view.rerender(state());
    expect(screen.getByText("Review Mac is offline")).toBeTruthy();
    expect(screen.queryByTestId("sidebar-project-empty-state")).toBeNull();
    expect(screen.queryByRole("button", { name: "sidebar.actions.addProject" })).toBeNull();

    fixture.hostStates["host-b"] = { status: "online", connectionEpoch: 2, retrying: false };
    view.rerender(state());
    expect(screen.queryByTestId("sidebar-host-offline")).toBeNull();
    expect(screen.getByText("common.emptyCause.noFactories.title")).toBeTruthy();
  });

  it("names and retries each unavailable host independently", () => {
    fixture.hostStates["host-a"] = { status: "offline", connectionEpoch: 1, retrying: false };
    fixture.hostStates["host-b"] = { status: "connecting", connectionEpoch: 2, retrying: false };
    render(state());

    expect(screen.getByText("Build Mac is offline")).toBeTruthy();
    expect(screen.getByText("Review Mac is offline")).toBeTruthy();
    expect(screen.getAllByTestId("sidebar-host-offline")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "common.actions.retry: Review Mac" }));
    expect(fixture.retryConnectionNow).toHaveBeenCalledExactlyOnceWith("host-b");
    expect(screen.queryByTestId("sidebar-project-empty-state")).toBeNull();
  });

  it("does not expose New Factory while another host is still connecting, even after an old empty snapshot", () => {
    fixture.hostStates["host-b"] = { status: "connecting", connectionEpoch: 0, retrying: false };
    render(state());
    expect(screen.getByTestId("sidebar-agent-list-skeleton")).toBeTruthy();
    expect(screen.queryByTestId("sidebar-project-empty-state")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows a named Retry after every first-connection probe fails, without waiting for a runtime status change", () => {
    fixture.hostStates["host-b"] = {
      status: "connecting",
      connectionEpoch: 0,
      retrying: false,
      probes: new Map([["direct-b", { status: "unavailable" }]]),
    };
    render(
      <SidebarAllHostZeroRowsState
        hosts={hosts}
        isInitialLoad
        onAddProject={fixture.openProject}
      />,
    );

    expect(screen.getByText("Review Mac is offline")).toBeTruthy();
    expect(screen.getByRole("button", { name: "common.actions.retry: Review Mac" })).toBeTruthy();
    expect(screen.queryByTestId("sidebar-agent-list-skeleton")).toBeNull();
    expect(screen.queryByTestId("sidebar-project-empty-state")).toBeNull();
  });

  it("keeps the skeleton while another configured connection probe is pending", () => {
    const hostsWithTwoRoutes = [
      hosts[0]!,
      { ...hosts[1]!, connections: [{ id: "direct-b" }, { id: "relay-b" }] },
    ];
    fixture.hostStates["host-b"] = {
      status: "connecting",
      connectionEpoch: 0,
      retrying: false,
      probes: new Map([
        ["direct-b", { status: "unavailable" }],
        ["relay-b", { status: "pending" }],
      ]),
    };
    const view = render(
      <SidebarAllHostZeroRowsState
        hosts={hostsWithTwoRoutes}
        isInitialLoad
        onAddProject={fixture.openProject}
      />,
    );
    expect(screen.getByTestId("sidebar-agent-list-skeleton")).toBeTruthy();
    expect(screen.queryByTestId("sidebar-host-offline")).toBeNull();

    fixture.hostStates["host-b"] = {
      ...fixture.hostStates["host-b"]!,
      probes: new Map([["direct-b", { status: "unavailable" }]]),
    };
    view.rerender(
      <SidebarAllHostZeroRowsState
        hosts={hostsWithTwoRoutes}
        isInitialLoad
        onAddProject={fixture.openProject}
      />,
    );
    expect(screen.getByTestId("sidebar-agent-list-skeleton")).toBeTruthy();
    expect(screen.queryByTestId("sidebar-host-offline")).toBeNull();
  });
});

describe("SidebarStatusNoWorkspacesState", () => {
  const state = (
    isInitialLoad = false,
    hasActiveRowFilter = false,
    offlineHostId: string | null = null,
  ) => (
    <SidebarStatusNoWorkspacesState
      isInitialLoad={isInitialLoad}
      hasActiveRowFilter={hasActiveRowFilter}
      offlineHostId={offlineHostId}
    />
  );

  afterEach(cleanup);

  beforeEach(() => {
    fixture.hostFilters = [];
    fixture.hosts = [
      { serverId: "host-a", label: "Studio", connections: [{ id: "direct-a" }] },
      { serverId: "host-b", label: "Build Mac", connections: [{ id: "direct-b" }] },
      { serverId: "host-c", label: "Unselected Mac", connections: [{ id: "direct-c" }] },
    ];
    fixture.hostStates = {
      "host-a": { status: "online", connectionEpoch: 1, retrying: false },
      "host-b": { status: "online", connectionEpoch: 1, retrying: false },
      "host-c": { status: "online", connectionEpoch: 1, retrying: false },
    };
    fixture.setGroupMode.mockReset();
    fixture.setSearchQuery.mockReset();
    fixture.clearLabelFilter.mockReset();
    fixture.clearProjectFilters.mockReset();
  });

  it("offers one secondary return action only after every in-scope host is online", () => {
    render(state());

    expect(screen.getByTestId("sidebar-status-no-workspaces")).toBeTruthy();
    expect(screen.getByText("common.emptyCause.noWorkspaces.title")).toBeTruthy();
    expect(screen.getByText("common.emptyCause.noWorkspaces.detail")).toBeTruthy();
    const action = screen.getByRole("button", { name: "common.emptyCause.noWorkspaces.action" });
    fireEvent.click(action);
    expect(fixture.setGroupMode).toHaveBeenCalledExactlyOnceWith("project");
    expect(fixture.hostFilters).toEqual([]);
  });

  it("does not let an unselected offline host suppress the selected online host", () => {
    fixture.hostFilters = ["host-b"];
    fixture.hostStates["host-c"] = { status: "offline", connectionEpoch: 1, retrying: false };
    render(state());

    expect(screen.getByTestId("sidebar-status-no-workspaces")).toBeTruthy();
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it("defers to the existing host notice when a selected host is unavailable", () => {
    fixture.hostFilters = ["host-a", "host-b"];
    fixture.hostStates["host-b"] = { status: "offline", connectionEpoch: 1, retrying: false };
    render(state());

    expect(screen.queryByTestId("sidebar-status-no-workspaces")).toBeNull();
    expect(screen.queryByTestId("sidebar-agent-list-skeleton")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("keeps a loading indication while a selected host is pending or initial data is loading", () => {
    fixture.hostFilters = ["host-a", "host-b"];
    fixture.hostStates["host-b"] = { status: "connecting", connectionEpoch: 0, retrying: false };
    const view = render(state());
    expect(screen.getByTestId("sidebar-agent-list-skeleton")).toBeTruthy();
    expect(screen.queryByTestId("sidebar-status-no-workspaces")).toBeNull();

    fixture.hostStates["host-b"] = { status: "online", connectionEpoch: 1, retrying: false };
    view.rerender(state(true));
    expect(screen.getByTestId("sidebar-agent-list-skeleton")).toBeTruthy();
    expect(screen.queryByTestId("sidebar-status-no-workspaces")).toBeNull();
  });

  it("never replaces initial loading with a filtered-empty message", () => {
    const view = render(state(true, true));
    expect(screen.getByTestId("sidebar-agent-list-skeleton")).toBeTruthy();
    expect(screen.queryByTestId("sidebar-filter-empty-state")).toBeNull();

    view.rerender(state(false, true));
    expect(screen.getByTestId("sidebar-filter-empty-state")).toBeTruthy();
    expect(screen.queryByTestId("sidebar-status-no-workspaces")).toBeNull();
  });

  it("owns a single selected reconnect notice only when the parent has none", () => {
    fixture.hostFilters = ["host-b"];
    fixture.hostStates["host-b"] = { status: "connecting", connectionEpoch: 1, retrying: false };
    const view = render(state());
    expect(screen.getAllByTestId("sidebar-host-offline")).toHaveLength(1);
    expect(screen.getByText("common.emptyCause.hostOffline.title")).toBeTruthy();
    expect(screen.getByRole("button", { name: "common.actions.retry" })).toBeTruthy();
    expect(screen.queryByTestId("sidebar-status-no-workspaces")).toBeNull();

    view.rerender(state(false, false, "host-b"));
    expect(screen.queryByTestId("sidebar-host-offline")).toBeNull();
    fixture.hostStates["host-b"] = { status: "online", connectionEpoch: 2, retrying: false };
    view.rerender(state());
    expect(screen.getByTestId("sidebar-status-no-workspaces")).toBeTruthy();
  });

  it("shows Retry after every first-connection probe fails instead of a blank body", () => {
    fixture.hostFilters = ["host-b"];
    fixture.hostStates["host-b"] = {
      status: "connecting",
      connectionEpoch: 0,
      retrying: false,
      probes: new Map([["direct-b", { status: "unavailable" }]]),
    };
    render(state(true));
    expect(screen.getAllByTestId("sidebar-host-offline")).toHaveLength(1);
    expect(screen.queryByTestId("sidebar-agent-list-skeleton")).toBeNull();
    expect(screen.queryByTestId("sidebar-status-no-workspaces")).toBeNull();
  });
});

describe("SidebarHostOfflineNotice", () => {
  afterEach(cleanup);

  it("names the unavailable host and retries only that host", () => {
    fixture.retrying = false;
    fixture.retryConnectionNow.mockReset().mockResolvedValue(undefined);
    render(<SidebarHostOfflineNotice serverId="host-b" hostLabel="Build Mac" hasCachedRows />);

    expect(screen.getByText("Build Mac is offline")).toBeTruthy();
    expect(screen.queryByText("common.emptyCause.hostOffline.detail")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "common.actions.retry: Build Mac" }));
    expect(fixture.retryConnectionNow).toHaveBeenCalledExactlyOnceWith("host-b");
  });
});

describe("SidebarAllHostOfflineNotice", () => {
  afterEach(cleanup);

  beforeEach(() => {
    fixture.hostStates = {};
  });

  it("follows only its host from failure through reconnect to online", () => {
    fixture.status = "online";
    fixture.connectionEpoch = 1;
    fixture.retrying = false;
    const notice = () => (
      <SidebarAllHostOfflineNotice serverId="host-b" hostLabel="Build Mac" hasCachedRows />
    );
    const view = render(notice());
    expect(screen.queryByTestId("sidebar-host-offline")).toBeNull();

    fixture.status = "error";
    view.rerender(notice());
    expect(screen.getByText("Build Mac is offline")).toBeTruthy();

    fixture.status = "connecting";
    view.rerender(notice());
    expect(screen.getByText("Build Mac is offline")).toBeTruthy();

    fixture.status = "online";
    view.rerender(notice());
    expect(screen.queryByTestId("sidebar-host-offline")).toBeNull();

    fixture.status = "connecting";
    fixture.connectionEpoch = 0;
    view.rerender(notice());
    expect(screen.queryByTestId("sidebar-host-offline")).toBeNull();
  });
});
