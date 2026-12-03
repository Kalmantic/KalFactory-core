import { describe, expect, it } from "vitest";
import { parseProjectSavedSquads } from "./project-saved-squads";

describe("project saved squads", () => {
  it("only lists scoped templates from the matching project once", () => {
    const entry = (id: string, projectId?: string) => ({
      template: { id, name: id, projectScope: projectId ? { projectId } : undefined },
    });
    expect(
      parseProjectSavedSquads(
        {
          ok: true,
          templates: [
            entry("one", "project-a"),
            entry("one", "project-a"),
            entry("two", "project-b"),
            entry("legacy"),
          ],
        },
        "host-a",
        "project-a",
        "workspace-a",
      ),
    ).toEqual([{ serverId: "host-a", workspaceId: "workspace-a", templateId: "one", name: "one" }]);
    expect(
      parseProjectSavedSquads(
        { ok: true, templates: [entry("one", "project-a")] },
        "host-b",
        "project-b",
        "workspace-b",
      ),
    ).toEqual([]);
  });
  it("does not treat failed or malformed inventory as empty", () => {
    expect(() => parseProjectSavedSquads({ ok: false, templates: [] }, "h", "p", "w")).toThrow();
  });
});
