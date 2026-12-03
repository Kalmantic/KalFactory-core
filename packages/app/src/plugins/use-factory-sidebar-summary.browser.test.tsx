import React, { act, Component, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, expect, it } from "vitest";
import { DaemonClient, type ConnectionState } from "@openkals/client/internal/daemon-client";
import { HostRuntimeStore } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { pluginRegistry } from "./registry";
import { useFactorySidebarSummary } from "./use-factory-sidebar-summary";

// The production runtime deliberately adopts a real HostRuntimeStore through
// this bootstrap handoff. Constructor ports prevent daemon/network/storage IO;
// no module or exported function is replaced.
const values = new Map<string, string>();
const clients = new Map<string, SidebarClient>();
const previousRuntime = Reflect.get(globalThis, "__openkalsHostRuntimeStore");
const previousActFlag = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
const runtime = new HostRuntimeStore({
  storage: {
    getItem: async (key) => values.get(key) ?? null,
    setItem: async (key, value) => {
      values.set(key, value);
    },
    removeItem: async (key) => {
      values.delete(key);
    },
  },
  deps: {
    createClient: ({ host }) => {
      const client = clients.get(host.serverId);
      if (!client) throw new Error("Only explicitly declared in-memory clients may be used");
      return client;
    },
    connectToDaemon: async () => {
      throw new Error("No network probe may start in this fixture");
    },
    getClientId: async () => "factory-sidebar-regression",
    mountClientHandlers: () => () => undefined,
  },
  revokePushNotifications: async () => undefined,
});
Reflect.set(globalThis, "__openkalsHostRuntimeStore", runtime);
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const mounted: Array<{ root: Root; container: HTMLDivElement }> = [];
afterEach(async () => {
  for (const item of mounted.splice(0)) {
    act(() => item.root.unmount());
    item.container.remove();
  }
  for (const id of clients.keys()) {
    pluginRegistry.removeHost(id);
    await runtime.removeHost(id);
  }
  clients.clear();
});
afterAll(() => {
  if (previousRuntime === undefined)
    Reflect.deleteProperty(globalThis, "__openkalsHostRuntimeStore");
  else Reflect.set(globalThis, "__openkalsHostRuntimeStore", previousRuntime);
  if (previousActFlag === undefined) Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  else Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousActFlag);
});

const summary = {
  schemaVersion: 1,
  coverage: "complete",
  observedAt: "2026-10-13T20:00:00.000Z",
  rows: [],
  errors: [],
};
class SidebarClient extends DaemonClient {
  readonly requests: Array<{ pluginId: string; method: string; input: unknown }> = [];
  response: Promise<unknown> | null = null;
  constructor(readonly hostId: string) {
    // The real client constructor does not open a socket. Every lifecycle/RPC
    // method used by these runtime constructor ports is in-memory below.
    super({
      url: "ws://unused.invalid",
      clientId: "sidebar-controlled-port",
      reconnect: { enabled: false },
    });
  }
  override getConnectionState(): ConnectionState {
    return { status: "connected" };
  }
  override subscribeConnectionStatus(listener: (state: ConnectionState) => void) {
    listener({ status: "connected" });
    return () => undefined;
  }
  override async connect() {}
  override async close() {}
  override async ping(): ReturnType<DaemonClient["ping"]> {
    return {
      requestId: "controlled-ping",
      clientSentAt: 0,
      serverReceivedAt: 0,
      serverSentAt: 0,
      rttMs: 0,
    };
  }
  override getLastServerInfoMessage(): ReturnType<DaemonClient["getLastServerInfoMessage"]> {
    return {
      status: "server_info",
      serverId: this.hostId,
      hostname: null,
      version: null,
      features: { workspaceMultiplicity: false },
    };
  }
  override async fetchAgents(): ReturnType<DaemonClient["fetchAgents"]> {
    return {
      requestId: "controlled-agent-page",
      entries: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    };
  }
  override async invokePluginRpc(
    pluginId: string,
    method: string,
    input: unknown,
  ): Promise<unknown> {
    this.requests.push({ pluginId, method, input });
    if (this.requests.length >= 10) return new Promise(() => undefined);
    return this.response ?? summary;
  }
}

async function capableHost(id: string) {
  const client = new SidebarClient(id);
  clients.set(id, client);
  await runtime.upsertDirectConnection({
    serverId: id,
    endpoint: `127.0.0.1:${18_000 + clients.size}`,
    existingClient: client,
  });
  await expect.poll(() => runtime.getSnapshot(id)?.connectionStatus).toBe("online");
  useSessionStore.getState().updateSessionServerInfo(id, {
    serverId: id,
    hostname: null,
    version: null,
    features: { workspaceMultiplicity: false },
  });
  // A genuine compiled contribution passes through the actual registry/SDK
  // evaluator. It contributes capability only, not a replacement RPC hook.
  pluginRegistry.installCatalog(id, [
    {
      id: "software-factory",
      clientBundle:
        "() => ({default: plugin => {plugin.addSurface('attention', () => null); return () => {};}})",
    },
  ]);
  return client;
}

async function mountHook(enabled = true, selected?: readonly string[]) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const record = { root, container };
  mounted.push(record);
  const errors: string[] = [];
  let latest: ReturnType<typeof useFactorySidebarSummary> | null = null;
  let renders = 0;
  function Probe({
    active,
    filters,
    noise,
  }: {
    active: boolean;
    filters?: readonly string[];
    noise: number;
  }) {
    latest = useFactorySidebarSummary(active, filters);
    renders += 1;
    if (renders > 20) throw new Error("Bounded sidebar refresh loop: more than twenty renders");
    return (
      <div>
        {noise}:{latest.summaries.map((item) => `${item.serverId}:${item.coverage}`).join(",")}
      </div>
    );
  }
  const caught = recordErrors(errors);
  const render = async (active = enabled, filters = selected, noise = 0) => {
    await act(async () => {
      root.render(
        <BoundError caught={caught}>
          <Probe active={active} filters={filters} noise={noise} />
        </BoundError>,
      );
    });
  };
  await render();
  return {
    container,
    errors,
    render,
    latest: () => latest,
    unmount: () => {
      act(() => root.unmount());
      mounted.splice(mounted.indexOf(record), 1);
      container.remove();
    },
  };
}

class BoundError extends Component<
  { children: ReactNode; caught: (error: Error) => void },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error) {
    this.props.caught(error);
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

function recordErrors(errors: string[]) {
  return (error: Error) => errors.push(error.message);
}

it("omitted host filter does not retrigger the empty-inventory effect after its own response render", async () => {
  let renders = 0;
  const errors: string[] = [];
  function Probe() {
    const result = useFactorySidebarSummary();
    renders += 1;
    // Reproduce the original loop without allowing an unbounded React storm.
    if (renders > 10) throw new Error("Bounded sidebar refresh loop: more than ten renders");
    return <div data-testid="sidebar-hook-state">{String(result.available)}</div>;
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  const caught = recordErrors(errors);
  await act(async () => {
    root.render(
      <BoundError caught={caught}>
        <Probe />
      </BoundError>,
    );
  });
  expect(errors).toEqual([]);
  expect(renders).toBeLessThanOrEqual(3);
  expect(container.textContent).toBe("false");
});

it("one summary response and unrelated rerenders do not restart the initial read", async () => {
  const client = await capableHost("sidebar-a");
  const view = await mountHook();
  expect(client.requests).toEqual([
    { pluginId: "software-factory", method: "factory.sidebar.summary", input: {} },
  ]);
  expect(view.container.textContent).toBe("0:sidebar-a:complete");
  await view.render(true, undefined, 1);
  await view.render(true, undefined, 2);
  expect(client.requests).toHaveLength(1);
  expect(view.errors).toEqual([]);
});

it("disabled polling remains quiet on a capable host and can be enabled once", async () => {
  const client = await capableHost("sidebar-disabled");
  const view = await mountHook(false);
  expect(client.requests).toHaveLength(0);
  await view.render(false, undefined, 1);
  expect(client.requests).toHaveLength(0);
  expect(view.errors).toEqual([]);
  await view.render(true);
  expect(client.requests).toHaveLength(1);
});

it("filter replacement and unmount fence late pending summary responses", async () => {
  const first = await capableHost("sidebar-first");
  const second = await capableHost("sidebar-second");
  let resolve!: (value: unknown) => void;
  first.response = new Promise((done) => {
    resolve = done;
  });
  const view = await mountHook(true, ["sidebar-first"]);
  expect(first.requests).toHaveLength(1);
  expect(second.requests).toHaveLength(0);
  const nextFilters = ["sidebar-second"];
  await view.render(true, nextFilters);
  expect(second.requests).toHaveLength(1);
  expect(view.container.textContent).toBe("0:sidebar-second:complete");
  await act(async () => {
    resolve(summary);
  });
  expect(view.container.textContent).toBe("0:sidebar-second:complete");
  let resolveSecond!: (value: unknown) => void;
  second.response = new Promise((done) => {
    resolveSecond = done;
  });
  await view.render(false, nextFilters);
  await view.render(true, nextFilters);
  expect(second.requests).toHaveLength(2);
  view.unmount();
  await act(async () => {
    resolveSecond(summary);
  });
  expect(second.requests).toHaveLength(2);
  expect(view.errors).toEqual([]);
});

it("refreshes once on the real thirty-second interval and leaves no response-triggered loop", async () => {
  const client = await capableHost("sidebar-clock");
  const view = await mountHook();
  expect(client.requests).toHaveLength(1);
  await expect.poll(() => client.requests.length, { timeout: 32_000, interval: 100 }).toBe(2);
  expect(view.errors).toEqual([]);
  view.unmount();
  expect(client.requests).toHaveLength(2);
}, 35_000);
