import type { LucideIcon } from "lucide-react-native";
import {
  Activity,
  AppWindow,
  Bell,
  BookOpen,
  Bot,
  ChartNoAxesColumn,
  CircleHelp,
  Code,
  Factory,
  Folder,
  Info,
  Key,
  Keyboard,
  Link,
  Lock,
  Monitor,
  Puzzle,
  SlidersHorizontal,
  Smartphone,
  SquareTerminal,
  Sun,
  Type,
  User,
  Users,
  Wifi,
} from "lucide-react-native";
import type { HostSectionSlug, SettingsSectionSlug } from "@/utils/host-routes";
import { appDistribution } from "@/constants/distribution";

export type SettingsNavRuntime = "electron" | "web" | "native";
export type SettingsNavAvailability = "all" | "web" | "electron";

export type AppNavGroupId = "desktop" | "support" | "advanced";
export type HostNavGroupId = "setup" | "defaults" | "access";

export interface SettingsNavItem<Id extends string = string, Group extends string = string> {
  readonly id: Id;
  readonly labelKey: string;
  readonly keywords: readonly string[];
  readonly icon: LucideIcon;
  readonly availability: SettingsNavAvailability;
  readonly group?: Group;
}

export interface SettingsNavGroup<Id extends string = string> {
  readonly id: Id;
  readonly labelKey: string;
}

export type AppNavItem = SettingsNavItem<SettingsSectionSlug, AppNavGroupId>;
export type HostNavItem = SettingsNavItem<HostSectionSlug, HostNavGroupId>;
export type AppNavGroup = SettingsNavGroup<AppNavGroupId>;
export type HostNavGroup = SettingsNavGroup<HostNavGroupId>;

const keyword = (key: string) => `settings.searchKeywords.${key}`;

export const APP_NAV_GROUPS = [
  { id: "desktop", labelKey: "settings.groups.desktop" },
  { id: "support", labelKey: "settings.groups.support" },
  { id: "advanced", labelKey: "settings.groups.advanced" },
] as const satisfies readonly AppNavGroup[];

export const HOST_NAV_GROUPS = [
  { id: "setup", labelKey: "settings.groups.setup" },
  { id: "defaults", labelKey: "settings.groups.defaults" },
  { id: "access", labelKey: "settings.groups.access" },
] as const satisfies readonly HostNavGroup[];

export const APP_NAV_ITEMS = [
  {
    id: "general",
    labelKey: "settings.sections.factory",
    keywords: [keyword("general")],
    icon: SlidersHorizontal,
    availability: "all",
  },
  {
    id: "appearance",
    labelKey: "settings.sections.appearance",
    keywords: [keyword("appearance.theme"), keyword("appearance.font"), keyword("appearance.dark")],
    icon: Sun,
    availability: "all",
  },
  {
    id: "about",
    labelKey: "settings.sections.about",
    keywords: [keyword("about")],
    icon: Info,
    availability: "all",
  },
  {
    id: "account",
    labelKey: "settings.sections.account",
    keywords: [keyword("account")],
    icon: User,
    availability: "electron",
    group: "advanced",
  },
  {
    id: "integrations",
    labelKey: "settings.sections.integrations",
    keywords: [keyword("integrations")],
    icon: Link,
    availability: "electron",
    group: "advanced",
  },
  {
    id: "editor",
    labelKey: "settings.sections.editor",
    keywords: [keyword("editor")],
    icon: Code,
    availability: "web",
    group: "advanced",
  },
  {
    id: "shortcuts",
    labelKey: "settings.sections.shortcuts",
    keywords: [keyword("shortcuts")],
    icon: Keyboard,
    availability: "electron",
    group: "advanced",
  },
  {
    id: "notifications",
    labelKey: "settings.sections.notifications",
    keywords: [keyword("notifications")],
    icon: Bell,
    availability: "electron",
    group: "advanced",
  },
  {
    id: "permissions",
    labelKey: "settings.sections.permissions",
    keywords: [keyword("permissions")],
    icon: Lock,
    availability: "electron",
    group: "advanced",
  },
  {
    id: "diagnostics",
    labelKey: "settings.sections.diagnostics",
    keywords: [keyword("diagnostics")],
    icon: CircleHelp,
    availability: "all",
    group: "advanced",
  },
] as const satisfies readonly AppNavItem[];

export const HOST_NAV_ITEMS = [
  {
    id: "host",
    labelKey: "settings.hostSections.host",
    keywords: [keyword("overview"), keyword("host")],
    icon: Monitor,
    availability: "all",
  },
  {
    id: "projects",
    labelKey: "settings.hostSections.projects",
    keywords: [keyword("projects")],
    icon: Folder,
    availability: "all",
  },
  {
    id: "usage",
    labelKey: "settings.hostSections.usage",
    keywords: [keyword("usage"), keyword("quota")],
    icon: ChartNoAxesColumn,
    availability: "all",
  },
  {
    id: "pair-device",
    labelKey: "settings.host.pairDevices.rowTitle",
    keywords: [keyword("pairDevice"), keyword("pairing")],
    icon: Smartphone,
    availability: "all",
    group: "setup",
  },
  {
    id: "providers",
    labelKey: "settings.hostSections.providers",
    keywords: [keyword("providers.apiKey"), keyword("providers.model")],
    icon: Key,
    availability: "all",
    group: "setup",
  },
  {
    id: "plugins",
    labelKey: "settings.hostSections.plugins",
    keywords: [keyword("plugins")],
    icon: Puzzle,
    availability: "all",
    group: "setup",
  },
  {
    id: "profiler",
    labelKey: "settings.hostSections.profiler",
    keywords: [keyword("profiler")],
    icon: Activity,
    availability: "all",
    group: "setup",
  },
  {
    id: "agents",
    labelKey: "settings.hostSections.agents",
    keywords: [keyword("agents")],
    icon: Bot,
    availability: "all",
    group: "defaults",
  },
  {
    id: "factory",
    labelKey: "settings.hostSections.factory",
    keywords: [keyword("factory")],
    icon: Factory,
    availability: "all",
    group: "defaults",
  },
  {
    id: "skills",
    labelKey: "settings.hostSections.skills",
    keywords: [keyword("skills")],
    icon: BookOpen,
    availability: "all",
    group: "defaults",
  },
  {
    id: "terminals",
    labelKey: "settings.hostSections.terminals",
    keywords: [keyword("terminals.scrollback"), keyword("terminals.shell")],
    icon: SquareTerminal,
    availability: "all",
    group: "defaults",
  },
  {
    id: "workspaces",
    labelKey: "settings.hostSections.workspaces",
    keywords: [keyword("workspaces")],
    icon: AppWindow,
    availability: "all",
    group: "defaults",
  },
  {
    id: "metadata",
    labelKey: "settings.hostSections.metadata",
    keywords: [keyword("metadata")],
    icon: Type,
    availability: "all",
    group: "defaults",
  },
  {
    id: "connections",
    labelKey: "settings.hostSections.connections",
    keywords: [keyword("connections")],
    icon: Wifi,
    availability: "all",
    group: "access",
  },
  {
    id: "people",
    labelKey: "settings.hostSections.people",
    keywords: [keyword("people")],
    icon: Users,
    availability: "all",
    group: "access",
  },
] as const satisfies readonly HostNavItem[];

export interface GroupedSettingsNavItems<Item, Group extends SettingsNavGroup<string>> {
  readonly ungrouped: readonly Item[];
  readonly groups: readonly {
    readonly group: Group;
    readonly items: readonly Item[];
  }[];
}

export function isSettingsNavItemVisible(
  item: Pick<SettingsNavItem, "availability">,
  runtime: SettingsNavRuntime,
): boolean {
  if (item.availability === "all") return true;
  if (item.availability === "electron") return runtime === "electron";
  return runtime === "web" || runtime === "electron";
}

export function getVisibleAppNavItems(
  runtime: SettingsNavRuntime,
  capabilities: { officialAccount: boolean } = appDistribution,
): readonly AppNavItem[] {
  return APP_NAV_ITEMS.filter(
    (item) =>
      isSettingsNavItemVisible(item, runtime) &&
      (item.id !== "account" || capabilities.officialAccount),
  );
}

export function getVisibleHostNavItems(runtime: SettingsNavRuntime): readonly HostNavItem[] {
  return HOST_NAV_ITEMS.filter((item) => isSettingsNavItemVisible(item, runtime));
}

export function groupNavItems<Item extends object, Group extends SettingsNavGroup<string>>(
  items: readonly Item[],
  groups: readonly Group[],
): GroupedSettingsNavItems<Item, Group> {
  const ungrouped: Item[] = [];
  const grouped = groups.map((group) => ({ group, items: [] as Item[] }));
  const groupedById = new Map(grouped.map((entry) => [entry.group.id, entry]));

  for (const item of items) {
    const itemGroup = "group" in item ? (item.group as string | undefined) : undefined;
    if (!itemGroup) {
      ungrouped.push(item);
      continue;
    }

    const group = groupedById.get(itemGroup);
    if (!group) throw new Error(`Unknown settings navigation group: ${itemGroup}`);
    group.items.push(item);
  }

  return {
    ungrouped,
    groups: grouped.filter((entry) => entry.items.length > 0),
  };
}

export function buildAppNavGroups(
  runtime: SettingsNavRuntime,
  capabilities: { officialAccount: boolean } = appDistribution,
): GroupedSettingsNavItems<AppNavItem, AppNavGroup> {
  return groupNavItems(getVisibleAppNavItems(runtime, capabilities), APP_NAV_GROUPS);
}

export function buildHostNavGroups(
  runtime: SettingsNavRuntime,
): GroupedSettingsNavItems<HostNavItem, HostNavGroup> {
  return groupNavItems(getVisibleHostNavItems(runtime), HOST_NAV_GROUPS);
}
