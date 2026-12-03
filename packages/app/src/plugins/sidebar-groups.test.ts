import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import type { InstalledPlugin } from "./types";
import {
  CREATE_RAIL_MENU_SIDE,
  createRailOpensOnHover,
  groupPluginSidebarContributions,
  rememberPluginContributionHost,
  selectPluginSidebarTarget,
} from "./sidebar-groups";

function installed(serverId: string, contributionId = "main"): InstalledPlugin {
  return {
    id: "example",
    cleanup: () => undefined,
    serverId,
    clientBundle: serverId,
    queryClient: new QueryClient(),
    surfaces: [{ id: "surface", Component: () => null }],
    sidebarItems: [
      {
        id: contributionId,
        title: "Example",
        icon: "Blocks",
        surface: "surface",
      },
    ],
    workspacePanels: [],
    commandCenterItems: [],
    attachmentSources: [],
  };
}

describe("groupPluginSidebarContributions", () => {
  it("coalesces the same plugin contribution across hosts", () => {
    const groups = groupPluginSidebarContributions([installed("host-a"), installed("host-b")]);

    expect(groups).toHaveLength(1);
    expect(groups[0]?.targets.map((target) => target.plugin.serverId)).toEqual([
      "host-a",
      "host-b",
    ]);
  });

  it("keeps one plugin's sidebar items in contribution order", () => {
    const plugin: InstalledPlugin = {
      ...installed("host-a", "pr"),
      sidebarItems: [
        { id: "pr", title: "New PR", icon: "Plus", surface: "pr" },
        { id: "factory", title: "New Factory", icon: "Plus", surface: "floor" },
        { id: "agent", title: "Agent", icon: "Plus", surface: "agent" },
      ],
    };

    expect(groupPluginSidebarContributions([plugin]).map((group) => group.contributionId)).toEqual([
      "pr",
      "factory",
      "agent",
    ]);
  });

  it("opens the New menu to the right on hover, and as a sheet when compact", () => {
    expect(CREATE_RAIL_MENU_SIDE).toBe("right");
    expect(createRailOpensOnHover(false)).toBe(true);
    expect(createRailOpensOnHover(true)).toBe(false);
  });

  it("keeps different contribution ids separate", () => {
    const groups = groupPluginSidebarContributions([
      installed("host-a", "main"),
      installed("host-b", "settings"),
    ]);

    expect(groups.map((group) => group.key)).toEqual([
      "example/sidebar/main",
      "example/sidebar/settings",
    ]);
  });

  it("prefers the current host, then the remembered host, then the first available host", () => {
    const [group] = groupPluginSidebarContributions([installed("host-a"), installed("host-b")]);
    expect(group).toBeDefined();
    if (!group) return;

    expect(selectPluginSidebarTarget(group, "host-b")?.plugin.serverId).toBe("host-b");
    rememberPluginContributionHost(group.key, "host-b");
    expect(selectPluginSidebarTarget(group, "host-offline")?.plugin.serverId).toBe("host-b");
    expect(
      selectPluginSidebarTarget(group, "host-offline", new Set(["host-a"]))?.plugin.serverId,
    ).toBe("host-a");
  });

  it("does not select a contribution when none of its hosts are available", () => {
    const [group] = groupPluginSidebarContributions([installed("host-a")]);
    expect(group).toBeDefined();
    if (!group) return;

    expect(selectPluginSidebarTarget(group, "host-a", new Set())).toBeNull();
  });
});
