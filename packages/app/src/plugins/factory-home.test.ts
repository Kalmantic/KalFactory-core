import { describe, expect, it } from "vitest";
import {
  resolveCoworkerTabTarget,
  mountsFactoryFloorComposer,
  resolveFactoryIntakePanel,
  resolveFactoryHomePanel,
  resolveFactoryPrPanel,
  resolveFactoryPrTabTarget,
} from "./factory-home";

describe("resolveFactoryHomePanel", () => {
  it("mounts the host Floor composer on both Factory execution panels", () => {
    expect(mountsFactoryFloorComposer("factory-floor")).toBe(true);
    expect(mountsFactoryFloorComposer("factory-pr")).toBe(true);
    expect(mountsFactoryFloorComposer("factory-planning")).toBe(false);
  });

  it("returns the workspace factory-floor panel on the selected host", () => {
    expect(
      resolveFactoryHomePanel(
        [
          {
            id: "software-factory",
            serverId: "host-a",
            workspacePanels: [{ id: "factory-floor", context: "workspace" }],
          },
          {
            id: "other",
            serverId: "host-b",
            workspacePanels: [{ id: "factory-floor", context: "workspace" }],
          },
        ],
        "host-a",
      ),
    ).toEqual({ pluginId: "software-factory", panelId: "factory-floor" });
  });

  it("returns null when that host has no Factory panel", () => {
    expect(
      resolveFactoryHomePanel(
        [
          {
            id: "software-factory",
            serverId: "host-b",
            workspacePanels: [{ id: "factory-floor", context: "workspace" }],
          },
        ],
        "host-a",
      ),
    ).toBeNull();
  });

  it("returns the Work a PR tab target on the selected host", () => {
    const plugins = [
      {
        id: "software-factory",
        serverId: "host-a",
        workspacePanels: [
          { id: "factory-floor", context: "workspace" },
          { id: "factory-pr", context: "workspace" },
        ],
      },
    ];
    expect(resolveFactoryPrPanel(plugins, "host-a")).toEqual({
      pluginId: "software-factory",
      panelId: "factory-pr",
    });
    expect(resolveFactoryPrTabTarget(plugins, "host-a")).toEqual({
      kind: "plugin",
      pluginId: "software-factory",
      panelId: "factory-pr",
      context: "workspace",
    });
  });

  it("resolves the existing Plan Factory panel for an intake workspace", () => {
    expect(
      resolveFactoryIntakePanel(
        [
          {
            id: "software-factory",
            serverId: "host-a",
            workspacePanels: [{ id: "factory-planning", context: "workspace" }],
          },
        ],
        "host-a",
      ),
    ).toEqual({ pluginId: "software-factory", panelId: "factory-planning" });
  });
});

it("coworker tabs resolve only the selected host workspace contribution without mounting the Floor composer", () => {
  const plugins = [
    {
      id: "factory",
      serverId: "a",
      workspacePanels: [{ id: "ai-coworker", context: "workspace" }],
    },
  ];
  expect(resolveCoworkerTabTarget(plugins, "a")).toEqual({
    kind: "plugin",
    pluginId: "factory",
    panelId: "ai-coworker",
    context: "workspace",
  });
  expect(resolveCoworkerTabTarget(plugins, "b")).toBeNull();
  expect(mountsFactoryFloorComposer("ai-coworker")).toBe(false);
});
