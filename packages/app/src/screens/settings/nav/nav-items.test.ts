import { describe, expect, it, vi } from "vitest";

vi.mock("lucide-react-native", () => {
  const icon = () => null;
  return {
    Activity: icon,
    AppWindow: icon,
    Bell: icon,
    BookOpen: icon,
    Bot: icon,
    ChartNoAxesColumn: icon,
    CircleHelp: icon,
    Code: icon,
    Factory: icon,
    Folder: icon,
    Info: icon,
    Key: icon,
    Keyboard: icon,
    Link: icon,
    Lock: icon,
    Monitor: icon,
    Puzzle: icon,
    SlidersHorizontal: icon,
    Smartphone: icon,
    SquareTerminal: icon,
    Sun: icon,
    Type: icon,
    User: icon,
    Users: icon,
    Wifi: icon,
  };
});

vi.mock("@/constants/distribution", () => ({
  appDistribution: { officialAccount: true },
}));

import {
  APP_NAV_GROUPS,
  APP_NAV_ITEMS,
  HOST_NAV_GROUPS,
  HOST_NAV_ITEMS,
  buildAppNavGroups,
  buildHostNavGroups,
  getVisibleAppNavItems,
  getVisibleHostNavItems,
  groupNavItems,
} from "./nav-items";
import { ar } from "@/i18n/resources/ar";
import { en } from "@/i18n/resources/en";
import { es } from "@/i18n/resources/es";
import { fr } from "@/i18n/resources/fr";
import { ja } from "@/i18n/resources/ja";
import { ko } from "@/i18n/resources/ko";
import { ptBR } from "@/i18n/resources/pt-BR";
import { ru } from "@/i18n/resources/ru";
import { zhCN } from "@/i18n/resources/zh-CN";

function resolveResourceKey(resource: unknown, key: string): unknown {
  return key.split(".").reduce<unknown>((value, segment) => {
    if (typeof value !== "object" || value === null) return undefined;
    return (value as Record<string, unknown>)[segment];
  }, resource);
}

describe("settings navigation items", () => {
  it("keeps the declared app order and group registry order", () => {
    expect(APP_NAV_ITEMS.map((item) => item.id)).toEqual([
      "general",
      "appearance",
      "about",
      "account",
      "integrations",
      "editor",
      "shortcuts",
      "notifications",
      "permissions",
      "diagnostics",
    ]);
    expect(APP_NAV_GROUPS.map((group) => group.id)).toEqual(["desktop", "support", "advanced"]);
    expect(buildAppNavGroups("electron", { officialAccount: true })).toMatchObject({
      ungrouped: [{ id: "general" }, { id: "appearance" }, { id: "about" }],
      groups: [
        {
          group: { id: "advanced" },
          items: [
            { id: "account" },
            { id: "integrations" },
            { id: "editor" },
            { id: "shortcuts" },
            { id: "notifications" },
            { id: "permissions" },
            { id: "diagnostics" },
          ],
        },
      ],
    });
  });

  it("keeps setup tasks early and preserves the remaining host groups", () => {
    expect(HOST_NAV_ITEMS.map((item) => item.id)).toEqual([
      "host",
      "projects",
      "usage",
      "pair-device",
      "providers",
      "plugins",
      "profiler",
      "agents",
      "factory",
      "skills",
      "terminals",
      "workspaces",
      "metadata",
      "connections",
      "people",
    ]);
    expect(HOST_NAV_GROUPS.map((group) => group.id)).toEqual(["setup", "defaults", "access"]);
    expect(buildHostNavGroups("native")).toMatchObject({
      ungrouped: [{ id: "host" }, { id: "projects" }, { id: "usage" }],
      groups: [
        {
          group: { id: "setup" },
          items: [
            { id: "pair-device" },
            { id: "providers" },
            { id: "plugins" },
            { id: "profiler" },
          ],
        },
        {
          group: { id: "defaults" },
          items: [
            { id: "agents" },
            { id: "factory" },
            { id: "skills" },
            { id: "terminals" },
            { id: "workspaces" },
            { id: "metadata" },
          ],
        },
        { group: { id: "access" }, items: [{ id: "connections" }, { id: "people" }] },
      ],
    });
  });

  it("exposes 25 Electron, 20 browser, and 19 native destinations", () => {
    expect(getVisibleAppNavItems("electron", { officialAccount: true })).toHaveLength(10);
    expect(getVisibleHostNavItems("electron")).toHaveLength(15);
    expect(getVisibleAppNavItems("web", { officialAccount: true })).toHaveLength(5);
    expect(getVisibleHostNavItems("web")).toHaveLength(15);
    expect(getVisibleAppNavItems("native", { officialAccount: true })).toHaveLength(4);
    expect(getVisibleHostNavItems("native")).toHaveLength(15);
    expect(
      getVisibleAppNavItems("native", { officialAccount: true }).some(
        (item) => item.id === "editor",
      ),
    ).toBe(false);
  });

  it("removes the official account destination from self-hosted builds", () => {
    expect(
      getVisibleAppNavItems("electron", { officialAccount: false }).map((item) => item.id),
    ).not.toContain("account");
    expect(
      getVisibleAppNavItems("electron", { officialAccount: true }).map((item) => item.id),
    ).toContain("account");
  });

  it("keeps a group label only when the group has visible items", () => {
    const items = APP_NAV_ITEMS.filter((item) => item.id !== "diagnostics" && item.id !== "about");
    const grouped = groupNavItems(items, APP_NAV_GROUPS);

    expect(grouped.groups.map(({ group }) => group.id)).toEqual(["advanced"]);
  });

  it("uses i18n keys for labels and search keywords", () => {
    const itemIds = [...APP_NAV_ITEMS, ...HOST_NAV_ITEMS].map((item) => item.id);
    expect(new Set(itemIds).size).toBe(itemIds.length);

    for (const item of [...APP_NAV_ITEMS, ...HOST_NAV_ITEMS]) {
      expect(item.labelKey).toMatch(/^settings\.|^openProject\./);
      expect(item.keywords.length).toBeGreaterThan(0);
      expect(item.keywords.every((key) => key.startsWith("settings.searchKeywords."))).toBe(true);
    }
  });

  it("resolves every navigation metadata and filter key in every locale", () => {
    const metadataKeys = [
      ...APP_NAV_GROUPS.map((group) => group.labelKey),
      ...HOST_NAV_GROUPS.map((group) => group.labelKey),
      "settings.navFilter.placeholder",
      "settings.navFilter.clear",
      "settings.navFilter.empty",
      "settings.navFilter.count",
    ];
    for (const item of [...APP_NAV_ITEMS, ...HOST_NAV_ITEMS]) {
      metadataKeys.push(item.labelKey);
      metadataKeys.push(...item.keywords);
    }

    for (const resource of [en, ar, es, fr, ja, ko, ptBR, ru, zhCN]) {
      for (const key of metadataKeys) {
        const value = resolveResourceKey(resource, key);
        expect(value, key).toEqual(expect.any(String));
        expect((value as string).length, key).toBeGreaterThan(0);
      }
    }
  });

  it("rejects navigation items assigned to an undeclared group", () => {
    expect(() => groupNavItems([{ id: "orphan", group: "missing" }], APP_NAV_GROUPS)).toThrow(
      "Unknown settings navigation group: missing",
    );
  });
});
