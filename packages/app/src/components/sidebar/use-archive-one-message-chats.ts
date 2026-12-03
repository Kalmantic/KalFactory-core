import { useEffect, useMemo, useRef, useState } from "react";
import { oneMessageChats } from "@/components/sidebar/project-content";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import type { Agent } from "@/stores/session-store";

const RECHECK_MS = 5 * 60_000;

/** Archives a project's one-message chats on their host, once each; returns the chats to list. */
export function useArchiveOneMessageChats(chats: readonly Agent[]): readonly Agent[] {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), RECHECK_MS);
    return () => clearInterval(timer);
  }, []);
  const stale = useMemo(() => oneMessageChats(chats, now), [chats, now]);
  const attempted = useRef(new Set<string>());
  useEffect(() => {
    for (const agent of stale) {
      const key = `${agent.serverId}:${agent.id}`;
      if (attempted.current.has(key)) continue;
      const client = getHostRuntimeStore().getClient(agent.serverId);
      if (!client) continue;
      attempted.current.add(key);
      void client.archiveAgent(agent.id).catch(() => attempted.current.delete(key));
    }
  }, [stale]);
  return useMemo(() => {
    if (stale.length === 0) return chats;
    const hidden = new Set(stale);
    return chats.filter((agent) => !hidden.has(agent));
  }, [chats, stale]);
}
