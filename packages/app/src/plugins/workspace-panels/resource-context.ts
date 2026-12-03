import type { PluginPanelContext } from "@openkals/plugin";
import type { PluginWorkspaceTabTarget } from "@/workspace-tabs/model";

export function pluginPanelPresentation(
  context: PluginPanelContext | undefined,
): { title: string; subtitle: string } | null {
  if (!context || typeof context !== "object" || Array.isArray(context)) return null;
  const value = context.presentation;
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    typeof value.title !== "string"
  )
    return null;
  const title = value.title.trim();
  if (!title || title.length > 240) return null;
  return {
    title,
    subtitle: typeof value.subtitle === "string" ? value.subtitle.slice(0, 240) : "",
  };
}
export function pluginPanelResourceKey(target: PluginWorkspaceTabTarget): string {
  const base = `${target.pluginId}:${target.panelId}:${target.context}`;
  if (target.context !== "workspace") return base;
  const value = target.panelContext;
  const id = value && typeof value === "object" && !Array.isArray(value) ? value.resourceId : null;
  return typeof id === "string" && id.length > 0 && id.length <= 240
    ? `${base}:${JSON.stringify(id)}`
    : base;
}
