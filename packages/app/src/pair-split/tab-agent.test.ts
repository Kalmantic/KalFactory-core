import { expect, test } from "vitest";
import { coworkerTabName, tabAgentBelongsToWorkspace, workspaceTabAgentId } from "./tab-agent";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";
const target: WorkspaceTabTarget = {
  kind: "plugin",
  pluginId: "software-factory",
  panelId: "ai-coworker",
  context: "workspace",
  panelContext: {
    view: "run",
    resourceId: "run:123",
    runId: "123",
    agentId: "boris",
    presentation: { title: "Boris Cherny", subtitle: "Plan / trial" },
  },
};
test("a named run exposes its agent only after host ownership is verified", () => {
  expect(workspaceTabAgentId(target)).toBe("boris");
  expect(coworkerTabName(target)).toBe("Boris Cherny");
  expect(
    tabAgentBelongsToWorkspace(
      target,
      { workspaceId: "wks", labels: { "openkals.coworker.run-id": "123" } },
      "wks",
    ),
  ).toBe(true);
  for (const agent of [
    { workspaceId: "other", labels: { "openkals.coworker.run-id": "123" } },
    { workspaceId: "wks", labels: { "openkals.coworker.run-id": "other" } },
    { workspaceId: "wks", archivedAt: new Date(), labels: { "openkals.coworker.run-id": "123" } },
  ])
    expect(tabAgentBelongsToWorkspace(target, agent, "wks")).toBe(false);
});
test("choosers, document links and other plugins do not become pairable conversations", () => {
  for (const view of ["chooser", "document"])
    expect(
      workspaceTabAgentId({
        ...target,
        context: "workspace",
        panelContext: { view, agentId: "boris" },
      }),
    ).toBeNull();
  expect(workspaceTabAgentId({ ...target, pluginId: "other" })).toBeNull();
});
