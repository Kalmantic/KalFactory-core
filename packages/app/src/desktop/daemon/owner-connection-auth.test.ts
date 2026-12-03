import { describe, expect, it, vi } from "vitest";
import type { ConnectionState } from "@openkals/client/internal/daemon-client";
import type { HostConnection } from "@/types/host-connection";
import { mountDesktopOwnerConnectionAuth } from "./owner-connection-auth";

const local: HostConnection = {
  id: "local",
  type: "directTcp",
  endpoint: "127.0.0.1:1234",
  password: "local-secret",
};

function client(desktopManaged = true) {
  let listener: (state: ConnectionState) => void = () => {};
  return {
    subscribeConnectionStatus(next: typeof listener) {
      listener = next;
      next({ status: "idle" });
      return () => {
        listener = () => {};
      };
    },
    getLastServerInfoMessage: () => ({ serverId: "authenticated-server", desktopManaged }),
    state: (value: ConnectionState) => listener(value),
  };
}

describe("desktop owner connection authentication", () => {
  it("hands off the existing loopback credential only after server-info authentication and on reconnect", () => {
    const host = client();
    const register = vi.fn(async () => {});
    const unmount = mountDesktopOwnerConnectionAuth({
      client: host,
      connection: local,
      desktop: true,
      register,
    });
    host.state({ status: "connecting", attempt: 0 });
    expect(register).not.toHaveBeenCalled();
    host.state({ status: "connected" });
    host.state({ status: "connected" });
    expect(register.mock.calls).toEqual([
      [{ serverId: "authenticated-server", password: "local-secret" }],
    ]);
    host.state({ status: "disconnected" });
    host.state({ status: "connected" });
    expect(register).toHaveBeenCalledTimes(2);
    unmount();
    host.state({ status: "disconnected" });
    host.state({ status: "connected" });
    expect(register).toHaveBeenCalledTimes(2);
  });

  it.each<HostConnection>([
    { ...local, endpoint: "remote.example:1234" },
    { ...local, password: undefined },
    {
      id: "relay",
      type: "relay",
      relayEndpoint: "relay.example:443",
      daemonPublicKeyB64: "public-key",
    },
  ])("never hands off credentials for $type $endpoint", (connection) => {
    const host = client();
    const register = vi.fn(async () => {});
    mountDesktopOwnerConnectionAuth({ client: host, connection, desktop: true, register });
    host.state({ status: "connected" });
    expect(register).not.toHaveBeenCalled();
  });

  it("does nothing in a browser or for a non-managed local daemon", () => {
    const register = vi.fn(async () => {});
    const browser = client();
    const cli = client(false);
    mountDesktopOwnerConnectionAuth({
      client: browser,
      connection: local,
      desktop: false,
      register,
    });
    mountDesktopOwnerConnectionAuth({ client: cli, connection: local, desktop: true, register });
    browser.state({ status: "connected" });
    cli.state({ status: "connected" });
    expect(register).not.toHaveBeenCalled();
  });
});
