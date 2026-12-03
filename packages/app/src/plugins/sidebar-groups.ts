import type { InstalledPlugin, PluginSidebarContribution } from "./types";

const preferredHosts = new Map<string, string>();

export interface PluginSidebarTarget {
  plugin: InstalledPlugin;
  item: PluginSidebarContribution;
}

export interface PluginSidebarGroup {
  key: string;
  pluginId: string;
  contributionId: string;
  title: string;
  icon: string;
  targets: PluginSidebarTarget[];
}

export function groupPluginSidebarContributions(plugins: InstalledPlugin[]): PluginSidebarGroup[] {
  const groups = new Map<string, PluginSidebarGroup>();
  for (const plugin of plugins) {
    for (const item of plugin.sidebarItems) {
      const key = `${plugin.id}/sidebar/${item.id}`;
      const existing = groups.get(key);
      if (existing) {
        existing.targets.push({ plugin, item });
      } else {
        groups.set(key, {
          key,
          pluginId: plugin.id,
          contributionId: item.id,
          title: item.title,
          icon: item.icon,
          targets: [{ plugin, item }],
        });
      }
    }
  }
  return [...groups.values()];
}

export function getPreferredPluginContributionHost(groupKey: string): string | null {
  return preferredHosts.get(groupKey) ?? null;
}

/**
 * Choose the host for a shared contribution the same way every entry point
 * does: the current host wins, then the user's last choice, then the first
 * available installation. A caller can omit unavailable hosts (for example,
 * an offline Home tile) without changing the preference rule.
 */
export function selectPluginSidebarTarget(
  group: PluginSidebarGroup,
  currentHostId: string | null,
  availableServerIds?: ReadonlySet<string>,
): PluginSidebarTarget | null {
  const targets = availableServerIds
    ? group.targets.filter((target) => availableServerIds.has(target.plugin.serverId))
    : group.targets;
  const current = targets.find((target) => target.plugin.serverId === currentHostId);
  if (current) return current;
  const rememberedHostId = getPreferredPluginContributionHost(group.key);
  const remembered = targets.find((target) => target.plugin.serverId === rememberedHostId);
  return remembered ?? targets[0] ?? null;
}

/** Wide New opens beside the trigger. Compact opens a sheet on press. */
export const CREATE_RAIL_MENU_SIDE = "right" as const;

export function createRailOpensOnHover(compact: boolean): boolean {
  return !compact;
}

export function rememberPluginContributionHost(groupKey: string, serverId: string): void {
  preferredHosts.set(groupKey, serverId);
}
