import type { ConnectionState } from "@openkals/client/internal/daemon-client";
import { parseHostPort } from "@openkals/protocol/daemon-endpoints";
import type { HostConnection } from "@/types/host-connection";
import { invokeDesktopCommand } from "@/desktop/electron/invoke";
import { shouldUseDesktopDaemon } from "./desktop-daemon";

interface OwnerConnectionClient {
  subscribeConnectionStatus(listener: (state: ConnectionState) => void): () => void;
  getLastServerInfoMessage(): { serverId: string; desktopManaged?: boolean } | null;
}

/** Let main re-use an authenticated loopback password without changing daemon access rules. */
export function mountDesktopOwnerConnectionAuth(input: {
  client: OwnerConnectionClient;
  connection: HostConnection;
  desktop?: boolean;
  register?: (connection: { serverId: string; password: string }) => Promise<unknown>;
}): () => void {
  const { connection, client } = input;
  if (!(input.desktop ?? shouldUseDesktopDaemon())) return () => {};
  if (connection.type !== "directTcp" || !connection.password) return () => {};
  let host: string;
  try {
    host = parseHostPort(connection.endpoint).host.toLowerCase();
  } catch {
    return () => {};
  }
  if (host !== "localhost" && host !== "127.0.0.1" && host !== "::1") return () => {};
  const password = connection.password;
  const register =
    input.register ??
    ((auth) => invokeDesktopCommand("desktop_daemon_owner_connection_authenticated", auth));
  let connected = false;
  return client.subscribeConnectionStatus((state) => {
    const next = state.status === "connected";
    if (next === connected) return;
    connected = next;
    if (!connected) return;
    const info = client.getLastServerInfoMessage();
    if (info?.desktopManaged !== true) return;
    // Owner synchronization already reports failures in main without logging credentials.
    void register({ serverId: info.serverId, password }).catch(() => undefined);
  });
}
