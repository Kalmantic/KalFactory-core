import { useEffect, useRef } from "react";
import { isNative } from "@/constants/platform";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { sendOsNotification } from "@/utils/os-notifications";
import {
  advanceFactoryAttentionNotifications,
  type FactoryAttentionNotificationState,
} from "@/utils/factory-attention-notifications";
import { useFactorySidebarSummary } from "./use-factory-sidebar-summary";

/** Monitors installed Factory hosts even while the sidebar is collapsed or filtered. */
export function FactoryAttentionNotificationObserver() {
  const { summaries } = useFactorySidebarSummary(!isNative);
  const stateRef = useRef(new Map<string, FactoryAttentionNotificationState>());

  useEffect(() => {
    if (isNative) return;
    const activeHosts = new Set(summaries.map((summary) => summary.serverId));
    for (const serverId of stateRef.current.keys()) {
      if (!activeHosts.has(serverId)) stateRef.current.delete(serverId);
    }
    const runtime = getHostRuntimeStore();
    for (const summary of summaries) {
      const snapshot = runtime.getSnapshot(summary.serverId);
      const effectiveSummary =
        snapshot?.connectionStatus === "online"
          ? summary
          : { ...summary, coverage: "unavailable" as const, rows: [] };
      const next = advanceFactoryAttentionNotifications(
        stateRef.current.get(summary.serverId) ?? null,
        effectiveSummary,
        snapshot?.connectionEpoch ?? -1,
      );
      stateRef.current.set(summary.serverId, next.state);
      for (const notification of next.notifications) {
        void sendOsNotification(notification);
      }
    }
  }, [summaries]);

  return null;
}
