import type { Href } from "expo-router";
import {
  buildHostRootRoute,
  buildHostWorkspaceFactoryPanelRoute,
  buildHostWorkspaceOpenRoute,
  buildHostWorkspaceRoute,
  buildSettingsHostSectionRoute,
} from "@/utils/host-routes";

type NotificationData = Record<string, unknown> | null | undefined;
type NotificationRoute = Extract<Href, string>;

function readNonEmptyString(data: NotificationData, key: string): string | null {
  const value = data?.[key];
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function resolveNotificationTarget(data: NotificationData): {
  serverId: string | null;
  agentId: string | null;
  workspaceId: string | null;
  terminalId: string | null;
  factoryPanelId: "factory-floor" | "factory-pr" | null;
} {
  const panelId = readNonEmptyString(data, "factoryPanelId");
  return {
    serverId: readNonEmptyString(data, "serverId"),
    agentId: readNonEmptyString(data, "agentId"),
    workspaceId: readNonEmptyString(data, "workspaceId"),
    terminalId: readNonEmptyString(data, "terminalId"),
    factoryPanelId: panelId === "factory-floor" || panelId === "factory-pr" ? panelId : null,
  };
}

export function buildNotificationRoute(data: NotificationData): NotificationRoute {
  const { serverId, agentId, workspaceId, terminalId, factoryPanelId } =
    resolveNotificationTarget(data);
  if (serverId && workspaceId && agentId) {
    return buildHostWorkspaceOpenRoute(serverId, workspaceId, `agent:${agentId}`);
  }
  if (serverId && workspaceId && terminalId) {
    return buildHostWorkspaceOpenRoute(serverId, workspaceId, `terminal:${terminalId}`);
  }
  if (serverId && workspaceId && factoryPanelId) {
    return buildHostWorkspaceFactoryPanelRoute(serverId, workspaceId, factoryPanelId);
  }
  // Factory Medic opens the host's providers for a sign-in, or Factory settings for disk,
  // memory and parallel runs.
  const settingsSection = readNonEmptyString(data, "settingsSection");
  if (serverId && (settingsSection === "providers" || settingsSection === "factory")) {
    return buildSettingsHostSectionRoute(serverId, settingsSection);
  }
  if (serverId && workspaceId) {
    return buildHostWorkspaceRoute(serverId, workspaceId);
  }
  if (serverId) {
    return buildHostRootRoute(serverId);
  }
  return "/" as const;
}
