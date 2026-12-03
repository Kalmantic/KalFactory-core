import { buildNewWorkspaceRoute } from "@/utils/host-routes";
import type { RunMode } from "./run-mode";

/**
 * The start chat in a run mode. Every entry that starts Factory work opens it:
 * Build Something New in `factory`, Work on a PR in `pr`.
 */
export function buildRunModeChatRoute(serverId: string | null | undefined, mode: RunMode) {
  return buildNewWorkspaceRoute({ ...(serverId ? { serverId } : {}), runMode: mode });
}
