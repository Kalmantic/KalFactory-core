import { expect, test } from "vitest";
import { pluginPanelPresentation, pluginPanelResourceKey } from "./resource-context";
import type { PluginWorkspaceTabTarget } from "@/workspace-tabs/model";
test("a resource keeps its identity when its title or agent acknowledgement changes", () => {
  const target: PluginWorkspaceTabTarget = {
    kind: "plugin",
    pluginId: "software-factory",
    panelId: "ai-coworker",
    context: "workspace",
    panelContext: { resourceId: "run:first", presentation: { title: "Boris Cherny" } },
  };
  expect(
    pluginPanelResourceKey({
      ...target,
      panelContext: { resourceId: "run:first", agentId: "new", presentation: { title: "Renamed" } },
    }),
  ).toBe(pluginPanelResourceKey(target));
  expect(
    pluginPanelResourceKey({ ...target, panelContext: { resourceId: "run:second" } }),
  ).not.toBe(pluginPanelResourceKey(target));
  expect(pluginPanelResourceKey({ ...target, panelContext: { preset: "old" } })).toBe(
    "software-factory:ai-coworker:workspace",
  );
  expect(pluginPanelPresentation(target.panelContext)?.title).toBe("Boris Cherny");
  expect(pluginPanelPresentation({ presentation: { title: " " } })).toBeNull();
});
