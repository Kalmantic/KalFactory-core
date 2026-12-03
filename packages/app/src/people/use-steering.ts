import { useEffect, useMemo } from "react";
import { useMutation } from "@tanstack/react-query";
import type { SteeringPolicy, SteeringSnapshot } from "@openkals/protocol/multiplayer/steering";
import { useFetchQuery } from "@/data/query";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";

type SteeringChange =
  | { kind: "policy"; expectedRevision: string; policy: SteeringPolicy }
  | { kind: "decision"; sessionId: string; decision: "allow" | "block" };

export type SteeringLoadState =
  | { status: "offline" | "unsupported" | "loading" }
  | { status: "error"; error: Error }
  | { status: "loaded"; snapshot: SteeringSnapshot };

export function useSteering(serverId: string) {
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeature(serverId, "multiplayerSteering");
  const enabled = supported && connected && client !== null;
  const queryKey = useMemo(() => ["host", serverId, "steering"] as const, [serverId]);
  const query = useFetchQuery<SteeringSnapshot, Error>({
    queryKey,
    queryFn: () => {
      if (!client) throw new Error("Host is offline");
      return client.getSteering();
    },
    enabled,
    retry: false,
    dataShape: "value",
    staleTimeMs: 0,
  });
  const refetch = query.refetch;
  useEffect(() => {
    if (!enabled || !client) return undefined;
    return client.on("daemon.people.changed", () => {
      void refetch();
    });
  }, [client, enabled, refetch]);

  const change = useMutation({
    mutationFn: async (input: SteeringChange) => {
      if (!client) throw new Error("Host is offline");
      if (input.kind === "policy")
        return client.setSteering({
          expectedRevision: input.expectedRevision,
          policy: input.policy,
        });
      return client.decideSteering({ sessionId: input.sessionId, decision: input.decision });
    },
    onSettled: () => refetch(),
  });
  let state: SteeringLoadState;
  if (!client || !connected) state = { status: "offline" };
  else if (!supported) state = { status: "unsupported" };
  else if (query.data) state = { status: "loaded", snapshot: query.data };
  else if (query.error) state = { status: "error", error: query.error };
  else state = { status: "loading" };
  return { state, refresh: refetch, change, ownerKey: query.data?.owner?.uid ?? "unowned" };
}
