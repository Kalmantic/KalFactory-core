import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useFetchQuery } from "@/data/query";
import type { NewChatModelChoice } from "@/provider-selection/new-chat-model";
import { readNewChatModelDefault, writeNewChatModelDefault } from "./new-chat-model-storage";

const QUERY_KEY = ["new-chat-model-default"];

export function useNewChatModelDefault() {
  const queryClient = useQueryClient();
  const query = useFetchQuery({
    queryKey: QUERY_KEY,
    queryFn: () => readNewChatModelDefault(AsyncStorage),
    dataShape: "value",
    staleTimeMs: 86400000,
    gcTime: Infinity,
  });
  const save = useCallback(
    async (choice: NewChatModelChoice | null) => {
      await queryClient.cancelQueries({ queryKey: QUERY_KEY });
      await writeNewChatModelDefault(AsyncStorage, choice);
      queryClient.setQueryData(QUERY_KEY, choice);
    },
    [queryClient],
  );
  return { choice: query.data ?? null, isLoading: query.isPending, save };
}
