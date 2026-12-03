import { describe, expect, it } from "vitest";
import { agentPermissionTargetMatches } from "./embedded-agent-permissions.shared";

const labels = {
  "openkals.factory.id": "factory_one",
  "openkals.factory.station": "station_checker",
  "openkals.factory.generation": "2",
};
const agent = {
  id: "checker_two",
  workspaceId: "workspace_one",
  status: "running",
  archivedAt: null,
  labels,
};
const input = { agent, agentId: agent.id, workspaceId: agent.workspaceId, expectedLabels: labels };

describe("embedded permission target", () => {
  it("exposes only the selected host agent, workspace and station generation", () => {
    expect(agentPermissionTargetMatches(input)).toBe(true);
  });
  it.each([
    { ...input, agent: null },
    { ...input, agent: { ...agent, id: "another_agent" } },
    { ...input, agent: { ...agent, workspaceId: "another_workspace" } },
    { ...input, agent: { ...agent, archivedAt: "2026-11-16T00:00:00Z" } },
    { ...input, agent: { ...agent, status: "closed" } },
    { ...input, agent: { ...agent, status: "error" } },
    { ...input, agent: { ...agent, labels: {} } },
    {
      ...input,
      agent: { ...agent, labels: { ...labels, "openkals.factory.id": "factory_other" } },
    },
    {
      ...input,
      agent: { ...agent, labels: { ...labels, "openkals.factory.station": "station_maker" } },
    },
    { ...input, agent: { ...agent, labels: { ...labels, "openkals.factory.generation": "1" } } },
  ])("withholds actions from a missing, retired or mismatched target: %#", (invalid) => {
    expect(agentPermissionTargetMatches(invalid)).toBe(false);
  });
});
