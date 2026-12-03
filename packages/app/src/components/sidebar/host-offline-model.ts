import type { HostRuntimeConnectionStatus } from "@/runtime/host-runtime";

export interface SidebarHostConnectionFacts {
  status: HostRuntimeConnectionStatus;
  connectionEpoch: number;
  retrying: boolean;
}

/** Keep first connection distinct from a reconnect after loaded content. */
export function isSidebarHostUnavailable(facts: SidebarHostConnectionFacts): boolean {
  return (
    facts.status === "offline" ||
    facts.status === "error" ||
    (facts.status === "connecting" && (facts.connectionEpoch > 0 || facts.retrying))
  );
}

/** A first connection has failed only after every configured route has finished probing. */
export function hasOnlyUnavailableHostConnections(
  connectionIds: readonly string[],
  probes: ReadonlyMap<string, { status: string }> | null,
): boolean {
  return (
    connectionIds.length > 0 &&
    connectionIds.every((connectionId) => probes?.get(connectionId)?.status === "unavailable")
  );
}
