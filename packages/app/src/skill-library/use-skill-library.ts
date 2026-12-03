import { useCallback, useMemo } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { SkillLibrarySnapshot } from "@openkals/protocol/messages";
import { useFetchQuery } from "@/data/query";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import type { SkillImportTransport } from "./skill-import-model";

export type SkillLibraryLoadState =
  | { status: "offline" }
  | { status: "unsupported" }
  | { status: "loading" }
  | { status: "error"; error: Error }
  | { status: "loaded"; snapshot: SkillLibrarySnapshot };

/** The selected host's Skills library. Detection of `skillLibrary` happens here, once. */
export function useSkillLibrary(serverId: string) {
  const { t } = useTranslation();
  const offline = useCallback(() => new Error(t("settings.host.skillLibrary.unavailable")), [t]);
  const queryClient = useQueryClient();
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeature(serverId, "skillLibrary");
  const queryKey = useMemo(() => ["host", serverId, "skill-library"] as const, [serverId]);
  const query = useFetchQuery<SkillLibrarySnapshot, Error>({
    queryKey,
    queryFn: () => {
      if (!client) throw offline();
      return client.listSkillLibrary();
    },
    enabled: supported && connected && client !== null,
    retry: false,
    dataShape: "value",
    staleTimeMs: 0,
  });
  const store = useCallback(
    (snapshot: SkillLibrarySnapshot) => queryClient.setQueryData(queryKey, snapshot),
    [queryClient, queryKey],
  );
  const toggle = useMutation({
    mutationFn: async (input: { id: string; enabled: boolean }) => {
      if (!client) throw offline();
      return client.setSkillEnabled(input.id, input.enabled);
    },
    onSuccess: store,
  });
  const remove = useMutation({
    mutationFn: async (id: string) => {
      if (!client) throw offline();
      return client.removeSkill(id);
    },
    onSuccess: ({ trashedTo: _trashedTo, ...snapshot }) => store(snapshot),
  });
  const transport = useMemo<SkillImportTransport | null>(
    () =>
      client
        ? {
            previewImport: (source) => client.previewSkillImport(source),
            install: (importId) => client.installSkill(importId),
            discard: (importId) => client.discardSkillImport(importId),
          }
        : null,
    [client],
  );
  const previewUpdate = useCallback(
    (id: string) => {
      if (!client) return Promise.reject(offline());
      return client.previewSkillUpdate(id);
    },
    [client, offline],
  );
  const refetch = query.refetch;
  const refresh = useCallback(async () => {
    await refetch();
  }, [refetch]);

  let state: SkillLibraryLoadState;
  if (!connected || !client) state = { status: "offline" };
  else if (!supported) state = { status: "unsupported" };
  else if (query.data) state = { status: "loaded", snapshot: query.data };
  else if (query.error) state = { status: "error", error: query.error };
  else state = { status: "loading" };

  return {
    state,
    refreshing: query.isFetching,
    refresh,
    store,
    transport,
    previewUpdate,
    setEnabled: toggle.mutateAsync,
    togglePendingId: toggle.isPending ? (toggle.variables?.id ?? null) : null,
    remove: remove.mutateAsync,
    removing: remove.isPending,
  };
}
