/**
 * @vitest-environment jsdom
 */
import { i18n as testI18n } from "@/i18n/i18next";
import React, { type ReactElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DaemonClient } from "@openkals/client/internal/daemon-client";
import type { PluginListItem, PluginLogEntry } from "@openkals/protocol/messages";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatAbsoluteTimestamp } from "@/utils/time";
import { HostPluginsPage } from "./plugins-page";

void testI18n;

const runtime = vi.hoisted(() => ({
  connected: true,
  focused: true,
  supported: true,
  logsSupported: true,
  client: null as DaemonClient | null,
  clients: {} as Record<string, DaemonClient>,
  hosts: [
    { serverId: "host-a", label: "Dev host" },
    { serverId: "host-b", label: "Other host" },
  ],
  push: vi.fn(),
}));
const timeTicker = vi.hoisted(() => ({ listeners: new Set<() => void>() }));
const badgeRenders = vi.hoisted(() => vi.fn());

vi.mock("@/utils/relative-time-ticker", () => ({
  subscribeToRelativeTimeTick: (_resolution: string, listener: () => void) => {
    timeTicker.listeners.add(listener);
    return () => timeTicker.listeners.delete(listener);
  },
}));

vi.mock("@/components/ui/status-badge", async () => {
  const ReactModule = await vi.importActual<typeof import("react")>("react");
  return {
    StatusBadge: ({ label }: { label: string }) => {
      badgeRenders();
      return ReactModule.createElement("span", null, label);
    },
  };
});

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: (serverId: string) => runtime.clients[serverId] ?? runtime.client,
  useHostRuntimeIsConnected: () => runtime.connected,
  useHosts: () => runtime.hosts,
}));

vi.mock("@react-navigation/native", () => ({ useIsFocused: () => runtime.focused }));

vi.mock("expo-router", () => ({
  useRouter: () => ({ push: runtime.push }),
}));

vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_serverId: string, feature: string) =>
    feature === "pluginLogs" ? runtime.logsSupported : runtime.supported,
}));

vi.mock("@/components/adaptive-modal-sheet", async () => {
  const ReactModule = await vi.importActual<typeof import("react")>("react");
  const actual = await vi.importActual<typeof import("@/components/adaptive-modal-sheet")>(
    "@/components/adaptive-modal-sheet",
  );
  return {
    ...actual,
    AdaptiveModalSheet: ({
      header,
      children,
      onClose,
    }: {
      header: { title: string; actions?: React.ReactNode };
      children: React.ReactNode;
      onClose(): void;
    }) =>
      ReactModule.createElement(
        "div",
        { role: "dialog" },
        ReactModule.createElement("h2", null, header.title),
        header.actions,
        ReactModule.createElement("button", { type: "button", onClick: onClose }, "Close"),
        children,
      ),
  };
});

vi.mock("react-native-reanimated", () => ({
  default: { View: "div" },
  Easing: { ease: "ease", inOut: (value: unknown) => value },
  interpolateColor: (value: number, _input: number[], output: string[]) =>
    value >= 1 ? output[1] : output[0],
  useAnimatedStyle: (factory: () => unknown) => factory(),
  useDerivedValue: (factory: () => unknown) => ({ value: factory() }),
  withTiming: (value: unknown) => value,
}));

vi.mock("@gorhom/bottom-sheet", async () => {
  const ReactModule = await vi.importActual<typeof import("react")>("react");
  const { ScrollView, TextInput } =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    BottomSheetBackdrop: () => null,
    BottomSheetModal: ReactModule.forwardRef(() => null),
    BottomSheetScrollView: ScrollView,
    BottomSheetTextInput: TextInput,
    useBottomSheetInternal: () => null,
  };
});

vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

vi.mock("@/constants/platform", () => ({
  getIsElectron: () => true,
  isWeb: true,
  isNative: false,
  isDev: true,
  getIsElectronMac: () => false,
}));

function never<T>(): Promise<T> {
  return new Promise<T>(() => undefined);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((complete, fail) => {
    resolve = complete;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function plugin(enabled = true): PluginListItem {
  return {
    id: "example",
    path: "/plugins/example",
    enabled,
    status: enabled ? "running" : "disabled",
  };
}

function createClient() {
  return {
    on: vi.fn(() => () => undefined),
    getDaemonConfig: vi.fn(async () => ({ config: { pluginsEnabled: true } })),
    patchDaemonConfig: vi.fn(async () => ({ config: { pluginsEnabled: true } })),
    listPlugins: vi.fn(async (): Promise<PluginListItem[]> => []),
    inspectDirectoryPlugin: vi.fn(async () => ({ id: "example" })),
    installDirectoryPlugin: vi.fn(async () => plugin()),
    reloadPlugin: vi.fn(async () => plugin()),
    enablePlugin: vi.fn(async () => plugin()),
    disablePlugin: vi.fn(async () => plugin(false)),
    removePlugin: vi.fn(async () => undefined),
    getPluginLogs: vi.fn(async (): Promise<PluginLogEntry[]> => []),
    invokePluginRpc: vi.fn(
      async (): Promise<{ ok: boolean; message: string | null; blockers?: unknown }> => ({
        ok: true,
        message: null,
      }),
    ),
  };
}

type PluginClient = ReturnType<typeof createClient>;

function renderPage(
  client: PluginClient | null,
  cachedPlugins?: PluginListItem[],
): { switchHost: (serverId: string) => void } {
  runtime.client = client as unknown as DaemonClient | null;
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  if (cachedPlugins) {
    queryClient.setQueryData(["plugins", "host-a"], cachedPlugins);
    queryClient.setQueryData(["daemon-config", "host-a"], { pluginsEnabled: true });
  }
  const element = (serverId: string): ReactElement => (
    <QueryClientProvider client={queryClient}>
      <HostPluginsPage serverId={serverId} />
    </QueryClientProvider>
  );
  const mounted = render(element("host-a"));
  return { switchHost: (serverId: string) => mounted.rerender(element(serverId)) };
}

describe("HostPluginsPage", () => {
  beforeEach(() => {
    vi.stubGlobal("React", React);
    runtime.connected = true;
    runtime.focused = true;
    runtime.supported = true;
    runtime.logsSupported = true;
    runtime.client = null;
    runtime.clients = {};
    runtime.push.mockReset();
    badgeRenders.mockClear();
    vi.stubGlobal(
      "confirm",
      vi.fn(() => true),
    );
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    timeTicker.listeners.clear();
    vi.unstubAllGlobals();
  });

  it("shows the daemon's last load attempt as relative and absolute time", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-01T12:00:00.000Z"));
    const client = createClient();
    const loadedAt = "2026-10-01T11:58:00.000Z";
    client.listPlugins.mockResolvedValue([{ ...plugin(), loadedAt, status: "failed" }]);
    renderPage(client);

    expect(await screen.findByText("Last load attempt")).toBeDefined();
    expect(screen.getByText("2 min ago")).toBeDefined();
    expect(screen.getByTestId("plugin-load-absolute").textContent).toBe(
      formatAbsoluteTimestamp(new Date(loadedAt)),
    );
  });

  it.each([undefined, "not-a-time"])(
    "shows Time unavailable when the daemon load time is %s",
    async (loadedAt) => {
      const client = createClient();
      client.listPlugins.mockResolvedValue([{ ...plugin(), loadedAt }]);
      renderPage(client);

      expect(await screen.findByText("Last load attempt")).toBeDefined();
      expect(screen.getByText("Time unavailable")).toBeDefined();
      expect(screen.queryByTestId("plugin-load-absolute")).toBeNull();
    },
  );

  it("advances the age without refetching or re-rendering the plugin row", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-01T12:00:00.000Z"));
    const client = createClient();
    client.listPlugins.mockResolvedValue([{ ...plugin(), loadedAt: "2026-10-01T11:58:00.000Z" }]);
    renderPage(client);

    expect(await screen.findByText("2 min ago")).toBeDefined();
    const badgeCount = badgeRenders.mock.calls.length;
    vi.setSystemTime(new Date("2026-10-01T12:01:00.000Z"));
    act(() => {
      for (const listener of timeTicker.listeners) listener();
    });

    expect(screen.getByText("3 min ago")).toBeDefined();
    expect(screen.queryByText("2 min ago")).toBeNull();
    expect(badgeRenders).toHaveBeenCalledTimes(badgeCount);
    expect(client.listPlugins).toHaveBeenCalledTimes(1);
  });

  it("does not carry a same-ID plugin age to another host", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-01T12:00:00.000Z"));
    const hostA = createClient();
    const hostB = createClient();
    const hostATime = "2026-10-01T11:59:00.000Z";
    const hostBTime = "2026-10-01T10:00:00.000Z";
    hostA.listPlugins.mockResolvedValue([{ ...plugin(), loadedAt: hostATime }]);
    hostB.listPlugins.mockResolvedValue([{ ...plugin(), loadedAt: hostBTime }]);
    runtime.clients = {
      "host-a": hostA as unknown as DaemonClient,
      "host-b": hostB as unknown as DaemonClient,
    };
    const page = renderPage(hostA);

    const hostARelative = await screen.findByText("1 min ago");
    page.switchHost("host-b");

    const hostBRelative = await screen.findByText("2 hr ago");
    expect(hostBRelative).not.toBe(hostARelative);
    expect(screen.queryByText("1 min ago")).toBeNull();
    expect(screen.getByTestId("plugin-load-absolute").textContent).toBe(
      formatAbsoluteTimestamp(new Date(hostBTime)),
    );
    expect(hostA.listPlugins).toHaveBeenCalledTimes(1);
    expect(hostB.listPlugins).toHaveBeenCalledTimes(1);
  });

  it("pins Software Factory as first-party on Electron", async () => {
    const client = createClient();
    client.listPlugins.mockResolvedValue([
      {
        id: "software-factory",
        path: "/App/plugins/software-factory",
        enabled: true,
        status: "running",
      },
    ]);
    renderPage(client);

    await screen.findByText("software-factory");
    expect(screen.getByText("Software Factory is built in")).toBeDefined();
    expect(screen.getByText("Local")).toBeDefined();
    expect(screen.getByText("Not reported")).toBeDefined();
    expect(screen.getByText("Time unavailable")).toBeDefined();
    expect(screen.getByText("Revision not reported")).toBeDefined();
    expect(screen.queryByText(/^Version /)).toBeNull();
    expect(screen.getByRole("button", { name: "Reload" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Disable" })).toBeNull();
  });

  it("shows Packaged when the daemon reports a bundled plugin", async () => {
    const client = createClient();
    client.listPlugins.mockResolvedValue([
      {
        id: "software-factory",
        path: "/App/plugins/software-factory",
        enabled: true,
        status: "running",
        source: "packaged",
      },
    ]);
    renderPage(client);

    expect(await screen.findByText("Packaged")).toBeDefined();
    expect(screen.queryByText("Local")).toBeNull();
  });

  it("shows a host-reported plugin revision", async () => {
    const client = createClient();
    client.listPlugins.mockResolvedValue([
      {
        id: "example",
        path: "/plugins/example",
        enabled: true,
        status: "running",
        revision: "abc1234",
      },
    ]);
    renderPage(client);

    expect(await screen.findByText("Revision abc1234")).toBeDefined();
    expect(screen.queryByText("Revision not reported")).toBeNull();
  });

  it("shows a declared plugin version from the host", async () => {
    const client = createClient();
    client.listPlugins.mockResolvedValue([
      {
        id: "example",
        path: "/plugins/example",
        enabled: true,
        status: "running",
        version: "1.4.2",
      },
    ]);
    renderPage(client);

    expect(await screen.findByText("Version 1.4.2")).toBeDefined();
    expect(screen.queryByText("Not reported")).toBeNull();
  });

  it("explains why a disabled user plugin cannot reload and clears the reason after enabling", async () => {
    const client = createClient();
    client.listPlugins.mockResolvedValueOnce([plugin(false)]).mockResolvedValue([plugin(true)]);
    renderPage(client);

    const reload = await screen.findByRole("button", { name: "Reload" });
    expect(reload.getAttribute("aria-disabled")).toBe("true");
    const reason = screen.getByText("Enable this plugin before reloading.");
    expect(reload.getAttribute("aria-describedby")).toBe(reason.getAttribute("id"));
    const enable = screen.getByRole("button", { name: "Enable" });
    expect(enable.getAttribute("aria-disabled")).not.toBe("true");
    expect(client.reloadPlugin).not.toHaveBeenCalled();

    fireEvent.click(enable);
    await waitFor(() => expect(client.enablePlugin).toHaveBeenCalledWith("example"));
    await waitFor(() => expect(client.listPlugins).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.queryByText("Enable this plugin before reloading.")).toBeNull(),
    );
    expect(screen.getByRole("button", { name: "Reload" }).getAttribute("aria-disabled")).not.toBe(
      "true",
    );
    expect(
      screen.getByRole("button", { name: "Reload" }).getAttribute("aria-describedby"),
    ).toBeNull();
  });

  it("does not offer user-managed controls or the enable hint on disabled first-party Factory", async () => {
    const client = createClient();
    client.listPlugins.mockResolvedValue([{ ...plugin(false), id: "software-factory" }]);
    renderPage(client);

    const reload = await screen.findByRole("button", { name: "Reload" });
    expect(reload.getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByText("Enable this plugin before reloading.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Enable" })).toBeNull();
  });

  it("renders the offline state", () => {
    runtime.connected = false;
    renderPage(null);

    expect(screen.getByText("Host offline")).toBeDefined();
    expect(screen.getByText("Reconnect to view this host's data")).toBeDefined();
    expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
  });

  it("renders a catalog error and retries through the real query", async () => {
    const client = createClient();
    client.listPlugins.mockRejectedValueOnce(new Error("catalog exploded"));
    renderPage(client);

    expect(await screen.findByText("Unable to load plugins")).toBeDefined();
    expect(screen.getByText("catalog exploded")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => expect(client.listPlugins).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("No plugins configured")).toBeDefined();
  });

  it.each([
    ["reloadPlugin", "Reload", "Reloading…", true],
    ["disablePlugin", "Disable", "Disabling…", true],
    ["enablePlugin", "Enable", "Enabling…", false],
    ["removePlugin", "Remove", "Removing…", true],
  ] as const)("renders %s pending on its plugin row", async (method, trigger, pending, enabled) => {
    const client = createClient();
    client.listPlugins.mockResolvedValue([plugin(enabled)]);
    client[method].mockImplementation(() => never<never>());
    renderPage(client);

    fireEvent.click(await screen.findByRole("button", { name: trigger }));

    const pendingControl = await screen.findByRole("button", { name: pending });
    expect(pendingControl.getAttribute("aria-disabled")).toBe("true");
    expect(client[method]).toHaveBeenCalledTimes(1);
  });

  it("reloads a cached plugin while its mount refetch is pending", async () => {
    const client = createClient();
    client.listPlugins.mockImplementation(() => never<PluginListItem[]>());
    renderPage(client, [plugin()]);

    expect(client.listPlugins).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));

    await waitFor(() => expect(client.reloadPlugin).toHaveBeenCalledWith("example"));
  });

  it("leaves a plugin installed when removal is cancelled", async () => {
    const confirm = vi.fn((_message: string) => false);
    vi.stubGlobal("confirm", confirm);
    const client = createClient();
    client.listPlugins.mockResolvedValue([plugin()]);
    renderPage(client);

    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));

    expect(await screen.findByText("Kept example")).toBeDefined();
    expect(client.removePlugin).not.toHaveBeenCalled();
    expect(String(confirm.mock.calls[0]?.[0])).toContain("Host: Dev host");
    expect(String(confirm.mock.calls[0]?.[0])).toContain("Estimate unavailable");
    expect(String(confirm.mock.calls[0]?.[0])).toContain("Cancel leaves this unchanged.");
  });

  it("lists Factory reload blockers from the plugin guard", async () => {
    const client = createClient();
    client.listPlugins.mockResolvedValue([
      {
        id: "software-factory",
        path: "/plugins/software-factory",
        enabled: true,
        status: "running",
      },
    ]);
    const blockers = ["Cart", "Notes", "Search", "Done"].map((name, index) => ({
      factoryId: `fac_${index}`,
      name,
      status: "running",
      workspaceId: `ws-${index}`,
    }));
    client.invokePluginRpc
      .mockResolvedValueOnce({ ok: false, message: "blocked", blockers })
      .mockResolvedValueOnce({ ok: true, message: null });
    renderPage(client);

    fireEvent.click(await screen.findByRole("button", { name: "Reload" }));

    expect(await screen.findByText("Reload blocked by 4 running Factories")).toBeDefined();
    expect(screen.getByText("Cart")).toBeDefined();
    expect(screen.queryByText("Done")).toBeNull();
    expect(client.reloadPlugin).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Show all" }));
    expect(screen.getByText("Done")).toBeDefined();

    fireEvent.click(screen.getAllByRole("button", { name: "Open Factory" })[0]);
    expect(runtime.push).toHaveBeenCalledWith("/h/host-a/workspace/ws-0");

    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByText("Ready to reload")).toBeDefined();
    expect(client.reloadPlugin).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("plugin-reload-confirm"));
    await waitFor(() => expect(client.reloadPlugin).toHaveBeenCalledWith("software-factory"));
  });

  it("shows a reason-only Factory reload refusal and requires a successful recheck before explicit reload", async () => {
    const client = createClient();
    client.listPlugins.mockResolvedValue([
      {
        id: "software-factory",
        path: "/plugins/software-factory",
        enabled: true,
        status: "running",
      },
    ]);
    client.invokePluginRpc
      .mockResolvedValueOnce({
        ok: false,
        message: "Station is finishing a merge.",
        blockers: [],
      })
      .mockResolvedValueOnce({ ok: true, message: null, blockers: [] });
    renderPage(client);

    fireEvent.click(await screen.findByRole("button", { name: "Reload" }));

    expect(await screen.findByText("Reload blocked")).toBeDefined();
    expect(screen.getByText("Station is finishing a merge.")).toBeDefined();
    expect(screen.getByRole("button", { name: "Check again" })).toBeDefined();
    expect(screen.queryByTestId("plugin-reload-confirm")).toBeNull();
    expect(client.reloadPlugin).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByText("Ready to reload")).toBeDefined();
    expect(screen.queryByText("Station is finishing a merge.")).toBeNull();
    expect(client.reloadPlugin).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("plugin-reload-confirm"));
    await waitFor(() => expect(client.reloadPlugin).toHaveBeenCalledWith("software-factory"));
  });

  it("explains a Factory reload refusal without a reason and still requires explicit reload", async () => {
    const client = createClient();
    client.listPlugins.mockResolvedValue([
      {
        id: "software-factory",
        path: "/plugins/software-factory",
        enabled: true,
        status: "running",
      },
    ]);
    client.invokePluginRpc
      .mockResolvedValueOnce({ ok: false, message: null, blockers: [] })
      .mockResolvedValueOnce({ ok: true, message: null, blockers: [] });
    renderPage(client);

    fireEvent.click(await screen.findByRole("button", { name: "Reload" }));

    expect(await screen.findByText("Reload blocked")).toBeDefined();
    expect(
      screen.getByText("Factory cannot reload right now. Check again to see whether it is ready."),
    ).toBeDefined();
    expect(screen.queryByTestId("plugin-reload-confirm")).toBeNull();
    expect(client.reloadPlugin).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByText("Ready to reload")).toBeDefined();
    expect(client.reloadPlugin).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("plugin-reload-confirm"));
    await waitFor(() => expect(client.reloadPlugin).toHaveBeenCalledWith("software-factory"));
  });

  it("discards a blocked reload guard that resolves after switching hosts, including on return", async () => {
    const hostA = createClient();
    const hostB = createClient();
    const guard = deferred<{ ok: boolean; message: string; blockers: unknown[] }>();
    for (const client of [hostA, hostB])
      client.listPlugins.mockResolvedValue([
        {
          ...plugin(),
          id: "software-factory",
        },
      ]);
    hostA.invokePluginRpc.mockImplementationOnce(() => guard.promise);
    runtime.clients = {
      "host-a": hostA as unknown as DaemonClient,
      "host-b": hostB as unknown as DaemonClient,
    };
    const page = renderPage(hostA);

    fireEvent.click(await screen.findByRole("button", { name: "Reload" }));
    await waitFor(() => expect(hostA.invokePluginRpc).toHaveBeenCalledTimes(1));
    page.switchHost("host-b");
    await act(async () => {
      guard.resolve({ ok: false, message: "A Factory is still running.", blockers: [] });
    });
    await waitFor(() => expect(hostB.listPlugins).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("A Factory is still running.")).toBeNull();
    expect(screen.queryByTestId("plugin-reload-confirm")).toBeNull();

    page.switchHost("host-a");
    expect(screen.queryByText("A Factory is still running.")).toBeNull();
    expect(hostA.reloadPlugin).not.toHaveBeenCalled();
    expect(hostB.reloadPlugin).not.toHaveBeenCalled();
  });

  it("does not reload when a successful guard resolves after switching hosts and returning", async () => {
    const hostA = createClient();
    const hostB = createClient();
    const guard = deferred<{ ok: boolean; message: null; blockers: unknown[] }>();
    for (const client of [hostA, hostB]) {
      client.listPlugins.mockResolvedValue([{ ...plugin(), id: "software-factory" }]);
    }
    hostA.invokePluginRpc.mockImplementationOnce(() => guard.promise);
    runtime.clients = {
      "host-a": hostA as unknown as DaemonClient,
      "host-b": hostB as unknown as DaemonClient,
    };
    const page = renderPage(hostA);

    fireEvent.click(await screen.findByRole("button", { name: "Reload" }));
    await waitFor(() => expect(hostA.invokePluginRpc).toHaveBeenCalledTimes(1));
    page.switchHost("host-b");
    await waitFor(() => expect(hostB.listPlugins).toHaveBeenCalledTimes(1));
    page.switchHost("host-a");
    await act(async () => {
      guard.resolve({ ok: true, message: null, blockers: [] });
    });

    await waitFor(() => expect(screen.getByText("software-factory")).toBeDefined());
    expect(hostA.reloadPlugin).not.toHaveBeenCalled();
    expect(hostB.reloadPlugin).not.toHaveBeenCalled();
    expect(screen.queryByTestId("plugin-reload-confirm")).toBeNull();
  });

  it("does not show host A's reload failure on host B", async () => {
    const hostA = createClient();
    const hostB = createClient();
    const reload = deferred<PluginListItem>();
    for (const client of [hostA, hostB]) {
      client.listPlugins.mockResolvedValue([{ ...plugin(), id: "software-factory" }]);
    }
    hostA.reloadPlugin.mockImplementationOnce(() => reload.promise);
    runtime.clients = {
      "host-a": hostA as unknown as DaemonClient,
      "host-b": hostB as unknown as DaemonClient,
    };
    const page = renderPage(hostA);

    fireEvent.click(await screen.findByRole("button", { name: "Reload" }));
    await waitFor(() => expect(hostA.reloadPlugin).toHaveBeenCalledTimes(1));
    page.switchHost("host-b");
    await act(async () => {
      reload.reject(new Error("Host A reload failed"));
    });

    expect(screen.queryByText("Host A reload failed")).toBeNull();
    expect(screen.queryByTestId("plugin-management-feedback")).toBeNull();
    expect(hostB.reloadPlugin).not.toHaveBeenCalled();
  });

  it("does not carry a ready reload confirmation to another host or back", async () => {
    const hostA = createClient();
    const hostB = createClient();
    for (const client of [hostA, hostB]) {
      client.listPlugins.mockResolvedValue([{ ...plugin(), id: "software-factory" }]);
    }
    hostA.invokePluginRpc
      .mockResolvedValueOnce({ ok: false, message: "Busy", blockers: [] })
      .mockResolvedValueOnce({ ok: true, message: null, blockers: [] });
    runtime.clients = {
      "host-a": hostA as unknown as DaemonClient,
      "host-b": hostB as unknown as DaemonClient,
    };
    const page = renderPage(hostA);

    fireEvent.click(await screen.findByRole("button", { name: "Reload" }));
    fireEvent.click(await screen.findByRole("button", { name: "Check again" }));
    expect(await screen.findByText("Ready to reload")).toBeDefined();
    expect(screen.getByTestId("plugin-reload-confirm")).toBeDefined();

    page.switchHost("host-b");
    expect(screen.queryByTestId("plugin-reload-confirm")).toBeNull();
    page.switchHost("host-a");
    expect(screen.queryByTestId("plugin-reload-confirm")).toBeNull();
    expect(hostA.reloadPlugin).not.toHaveBeenCalled();
    expect(hostB.reloadPlugin).not.toHaveBeenCalled();
  });

  it("discards a pending recheck when the selected host changes", async () => {
    const hostA = createClient();
    const hostB = createClient();
    const recheck = deferred<{ ok: boolean; message: null; blockers: unknown[] }>();
    for (const client of [hostA, hostB]) {
      client.listPlugins.mockResolvedValue([{ ...plugin(), id: "software-factory" }]);
    }
    hostA.invokePluginRpc
      .mockResolvedValueOnce({ ok: false, message: "Busy", blockers: [] })
      .mockImplementationOnce(() => recheck.promise);
    runtime.clients = {
      "host-a": hostA as unknown as DaemonClient,
      "host-b": hostB as unknown as DaemonClient,
    };
    const page = renderPage(hostA);

    fireEvent.click(await screen.findByRole("button", { name: "Reload" }));
    fireEvent.click(await screen.findByRole("button", { name: "Check again" }));
    await waitFor(() => expect(hostA.invokePluginRpc).toHaveBeenCalledTimes(2));
    page.switchHost("host-b");
    await act(async () => {
      recheck.resolve({ ok: true, message: null, blockers: [] });
    });
    await waitFor(() => expect(hostB.listPlugins).toHaveBeenCalledTimes(1));
    page.switchHost("host-a");

    expect(screen.queryByText("Ready to reload")).toBeNull();
    expect(screen.queryByTestId("plugin-reload-confirm")).toBeNull();
    expect(hostA.reloadPlugin).not.toHaveBeenCalled();
    expect(hostB.reloadPlugin).not.toHaveBeenCalled();
  });

  it("does not resurrect feedback after closing a pending reload confirmation", async () => {
    const client = createClient();
    const reload = deferred<PluginListItem>();
    client.listPlugins.mockResolvedValue([{ ...plugin(), id: "software-factory" }]);
    client.invokePluginRpc
      .mockResolvedValueOnce({ ok: false, message: "Busy", blockers: [] })
      .mockResolvedValueOnce({ ok: true, message: null, blockers: [] });
    client.reloadPlugin.mockImplementationOnce(() => reload.promise);
    renderPage(client);

    fireEvent.click(await screen.findByRole("button", { name: "Reload" }));
    fireEvent.click(await screen.findByRole("button", { name: "Check again" }));
    fireEvent.click(await screen.findByTestId("plugin-reload-confirm"));
    await waitFor(() => expect(client.reloadPlugin).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByText("Ready to reload")).toBeNull();

    await act(async () => {
      reload.resolve(plugin());
    });
    expect(screen.queryByTestId("plugin-management-feedback")).toBeNull();
    expect(screen.queryByTestId("plugin-reload-confirm")).toBeNull();
  });

  it("discards a pending reload guard after Settings loses focus", async () => {
    const client = createClient();
    const guard = deferred<{ ok: boolean; message: string; blockers: unknown[] }>();
    client.listPlugins.mockResolvedValue([{ ...plugin(), id: "software-factory" }]);
    client.invokePluginRpc.mockImplementationOnce(() => guard.promise);
    const page = renderPage(client);

    fireEvent.click(await screen.findByRole("button", { name: "Reload" }));
    await waitFor(() => expect(client.invokePluginRpc).toHaveBeenCalledTimes(1));
    runtime.focused = false;
    page.switchHost("host-a");
    await act(async () => {
      guard.resolve({ ok: false, message: "Busy", blockers: [] });
    });
    runtime.focused = true;
    page.switchHost("host-a");

    expect(screen.queryByText("Busy")).toBeNull();
    expect(client.reloadPlugin).not.toHaveBeenCalled();
  });

  it("shows the Factory running refusal when reload fails", async () => {
    const client = createClient();
    client.listPlugins.mockResolvedValue([plugin()]);
    client.reloadPlugin.mockRejectedValue(
      new Error("A Factory is running. Stop it or wait until it finishes, then reload."),
    );
    renderPage(client);

    fireEvent.click(await screen.findByRole("button", { name: "Reload" }));

    expect(
      await screen.findByText(
        "A Factory is running. Stop it or wait until it finishes, then reload.",
      ),
    ).toBeDefined();
  });

  it("renders install pending through the real form and mutation", async () => {
    const client = createClient();
    client.installDirectoryPlugin.mockImplementation(() => never<never>());
    renderPage(client);

    fireEvent.change(screen.getByLabelText("Plugin directory"), {
      target: { value: "/plugins/example" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Install from folder" }));

    const pendingControl = await screen.findByRole("button", { name: "Installing…" });
    expect(pendingControl.getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByText("Enter a plugin directory to install")).toBeNull();
    expect(pendingControl.getAttribute("aria-describedby")).toBeNull();
    expect(client.installDirectoryPlugin).toHaveBeenCalledWith("/plugins/example", undefined);
  });

  it("explains the disabled install action until a nonblank directory is entered", async () => {
    const client = createClient();
    renderPage(client);

    const install = screen.getByRole("button", { name: "Install from folder" });
    const directory = screen.getByLabelText("Plugin directory");
    const reason = screen.getByText("Enter a plugin directory to install");
    expect(install.getAttribute("aria-disabled")).toBe("true");
    expect(install.getAttribute("aria-describedby")).toBe(reason.id);
    expect(install.getAttribute("aria-label")).toBeNull();

    fireEvent.change(directory, { target: { value: "   " } });
    expect(screen.getByText("Enter a plugin directory to install")).toBeDefined();
    expect(install.getAttribute("aria-disabled")).toBe("true");
    expect(client.installDirectoryPlugin).not.toHaveBeenCalled();

    fireEvent.change(directory, { target: { value: "/plugins/example" } });
    expect(screen.queryByText("Enter a plugin directory to install")).toBeNull();
    expect(install.getAttribute("aria-describedby")).toBeNull();
    expect(install.hasAttribute("disabled")).toBe(false);

    fireEvent.change(directory, { target: { value: "" } });
    expect(screen.getByText("Enter a plugin directory to install")).toBeDefined();
    expect(install.getAttribute("aria-disabled")).toBe("true");
  });

  it("hides the logs action when the host does not advertise support", async () => {
    runtime.logsSupported = false;
    const client = createClient();
    client.listPlugins.mockResolvedValue([plugin()]);
    renderPage(client);

    await screen.findByText("example");
    expect(screen.queryByRole("button", { name: "Logs" })).toBeNull();
  });

  it("opens readable stdout and stderr logs and refreshes them", async () => {
    const client = createClient();
    client.listPlugins.mockResolvedValue([plugin()]);
    client.getPluginLogs.mockResolvedValue([
      {
        sequence: 1,
        timestamp: "2026-08-16T12:00:00.000Z",
        stream: "stdout",
        message: "ready",
      },
      {
        sequence: 2,
        timestamp: "2026-08-16T12:00:01.000Z",
        stream: "stderr",
        message: "warning",
      },
    ]);
    renderPage(client);

    fireEvent.click(await screen.findByRole("button", { name: "Logs" }));

    expect(await screen.findByRole("dialog")).toBeDefined();
    expect(screen.getByText("Logs: example")).toBeDefined();
    expect(await screen.findByText("ready")).toBeDefined();
    expect(screen.getByText("warning")).toBeDefined();
    expect(screen.getByText(/stdout/)).toBeDefined();
    expect(screen.getByText(/stderr/)).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(client.getPluginLogs).toHaveBeenCalledTimes(2));
  });

  it("shows empty and recoverable error states for plugin logs", async () => {
    const client = createClient();
    client.listPlugins.mockResolvedValue([plugin()]);
    client.getPluginLogs.mockRejectedValueOnce(new Error("logs exploded"));
    renderPage(client);

    fireEvent.click(await screen.findByRole("button", { name: "Logs" }));
    expect(await screen.findByText("Unable to load plugin logs")).toBeDefined();
    expect(screen.getByText("logs exploded")).toBeDefined();

    fireEvent.click(screen.getAllByRole("button", { name: "Refresh" }).at(-1)!);
    await waitFor(() => expect(client.getPluginLogs).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("No plugin output yet")).toBeDefined();
  });
});
