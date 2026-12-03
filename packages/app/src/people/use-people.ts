import { useCallback, useEffect, useMemo } from "react";
import { useMutation } from "@tanstack/react-query";
import type { PeopleListSnapshot } from "@openkals/protocol/multiplayer/rpc-schemas";
import { useFetchQuery } from "@/data/query";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";

export type PeopleList = PeopleListSnapshot;

export type PeopleLoadState =
  | { status: "offline" }
  | { status: "unsupported" }
  | { status: "loading" }
  | { status: "error"; error: Error }
  | { status: "loaded"; list: PeopleList };

/** Who is connected to the selected host. Detection of `multiplayer` happens here, once. */
export function usePeople(serverId: string) {
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeature(serverId, "multiplayer");
  const enabled = supported && connected && client !== null;
  const queryKey = useMemo(() => ["host", serverId, "people"] as const, [serverId]);
  const query = useFetchQuery<PeopleList, Error>({
    queryKey,
    queryFn: () => {
      if (!client) throw new Error("Host is offline");
      return client.listPeople();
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

  const remove = useMutation({
    mutationFn: async (input: { sessionId: string; block: boolean }) => {
      if (!client) throw new Error("Host is offline");
      await client.removePerson(input);
    },
    onSettled: () => refetch(),
  });
  const unblock = useMutation({
    mutationFn: async (blockId: string) => {
      if (!client) throw new Error("Host is offline");
      await client.unblockPerson(blockId);
    },
    onSettled: () => refetch(),
  });
  const refresh = useCallback(async () => {
    await refetch();
  }, [refetch]);

  let state: PeopleLoadState;
  if (!connected || !client) state = { status: "offline" };
  else if (!supported) state = { status: "unsupported" };
  else if (query.data) state = { status: "loaded", list: query.data };
  else if (query.error) state = { status: "error", error: query.error };
  else state = { status: "loading" };

  return {
    state,
    refresh,
    remove: remove.mutateAsync,
    removingSessionId: remove.isPending ? (remove.variables?.sessionId ?? null) : null,
    unblock: unblock.mutateAsync,
    unblockingId: unblock.isPending ? (unblock.variables ?? null) : null,
  };
}
