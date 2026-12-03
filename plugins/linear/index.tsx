import type { PluginContext } from "@openkals/plugin";
import { LinearSetup } from "./setup.client";
import { createLinearClient, LinearError } from "./linear-client.server";
import {
  checkConnectionRpc,
  connectionStatusRpc,
  issueAttachments,
  searchIssuesRpc,
} from "./contracts.shared";

export default function contribute(plugin: PluginContext) {
  plugin.addSurface("setup", LinearSetup);
  plugin.addSidebarItem({ id: "linear", title: "Linear", icon: "CircleDot", surface: "setup" });
  plugin.addCommandCenterItem({
    id: "linear-setup",
    title: "Linear setup",
    icon: "CircleDot",
    context: "global",
    onSelect({ openSurface }) {
      openSurface("setup");
    },
  });
  plugin.addAttachmentSource(issueAttachments);

  // Client compilation erases server imports and handlers; only the server
  // context has handle, so no server factory runs in the client contribution.
  if (!("handle" in plugin)) return () => undefined;
  const linear = createLinearClient();
  plugin.handle(connectionStatusRpc, () => linear.connectionStatus());
  plugin.handle(checkConnectionRpc, async () => {
    try {
      return await linear.checkConnection();
    } catch (error) {
      if (error instanceof LinearError) return { ok: false as const, error: error.code };
      return { ok: false as const, error: "unavailable" as const };
    }
  });
  plugin.handle(searchIssuesRpc, ({ query }) => linear.search(query));
  return linear.dispose;
}
