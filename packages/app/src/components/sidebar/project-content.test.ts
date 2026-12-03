import { describe, expect, it } from "vitest";
import type {
  SidebarProjectEntry,
  SidebarWorkspacePlacement,
} from "@/hooks/sidebar-workspaces-view-model";
import type { Agent } from "@/stores/session-store";
import type { FactorySidebarRow } from "@/utils/factory-sidebar-summary";
import { oneMessageChats, projectSidebarContent, workspacesWithoutSquads } from "./project-content";

const project = (viewKey: string, ids: string[]): SidebarProjectEntry => ({
  viewKey,
  projectName: viewKey,
  projectKind: "git",
  iconWorkingDir: "/repo",
  hosts: [],
  workspaces: ids.map(
    (workspaceId) => ({ serverId: "host", workspaceId }) as SidebarWorkspacePlacement,
  ),
});
const agent = (id: string, workspaceId: string, overrides: Partial<Agent> = {}) =>
  ({ id, serverId: "host", workspaceId, parentAgentId: null, labels: {}, ...overrides }) as Agent;
const squad = (factoryId: string, workspaceId: string | null, cwd: string) =>
  ({ factoryId, workspaceId, cwd, serverId: "host" }) as FactorySidebarRow;

describe("project sidebar content", () => {
  it("groups chats and squads by workspace identity and keeps multiple chats", () => {
    const result = projectSidebarContent({
      projects: [project("a", ["one", "two"]), project("b", ["three"])],
      agents: [
        agent("chat1", "one"),
        agent("chat2", "one"),
        agent("chat3", "two"),
        agent("chat4", "three"),
      ],
      squads: [squad("factory_x", "two", "/a"), squad("factory_x", "three", "/b")],
    });
    expect(result.projects[0]?.chats.map((item) => item.id)).toEqual(["chat1", "chat2", "chat3"]);
    expect(result.projects[0]?.squads.map((item) => item.cwd)).toEqual(["/a"]);
    expect(result.projects[1]?.squads.map((item) => item.cwd)).toEqual(["/b"]);
  });
  it("excludes archived, child, and execution agents without excluding planners", () => {
    const result = projectSidebarContent({
      projects: [project("a", ["one"])],
      squads: [],
      agents: [
        agent("archived", "one", { archivedAt: new Date() }),
        agent("child", "one", { parentAgentId: "parent" }),
        agent("worker", "one", { labels: { "openkals.factory.id": "factory_x" } }),
        agent("planner", "one", { labels: { "openkals.factory.intake-id": "intake_x" } }),
      ],
    });
    expect(result.projects[0]?.chats.map((item) => item.id)).toEqual(["planner"]);
  });
  it("deduplicates exact identities and leaves unresolved squads unlinked", () => {
    const run = squad("factory_x", "one", "/a");
    const orphan = squad("factory_x", null, "/other");
    const result = projectSidebarContent({
      projects: [project("a", ["one"])],
      agents: [agent("chat", "one"), agent("chat", "one")],
      squads: [run, run, orphan],
    });
    expect(result.projects[0]?.chats).toHaveLength(1);
    expect(result.projects[0]?.squads).toHaveLength(1);
    expect(result.unlinkedSquads).toEqual([orphan]);
  });
  it("does not revive an archived indexed agent from a stale detail record", () => {
    const result = projectSidebarContent({
      projects: [project("a", ["one"])],
      agents: [agent("chat", "one", { archivedAt: new Date() }), agent("chat", "one")],
      squads: [],
    });
    expect(result.projects[0]?.chats).toEqual([]);
  });
});

describe("workspaces under a project", () => {
  it("leaves out the workspaces a squad already stands for", () => {
    const workspaces = project("a", ["factory", "plain"]).workspaces;
    const listed = workspacesWithoutSquads(workspaces, [
      squad("f1", "factory", "/repo"),
      squad("f2", null, "/repo"),
    ]);
    expect(listed.map((workspace) => workspace.workspaceId)).toEqual(["plain"]);
  });
});

describe("one-message chats", () => {
  const hour = 60 * 60_000;
  const now = Date.parse("2026-11-09T12:00:00Z");
  const chat = (id: string, overrides: Partial<Agent> = {}) =>
    agent(id, "one", {
      status: "idle",
      activeTurn: null,
      pendingPermissions: [],
      createdAt: new Date(now - 3 * hour),
      lastUserMessageAt: new Date(now - 3 * hour + 50),
      lastActivityAt: new Date(now - 2 * hour),
      ...overrides,
    });

  it("picks quiet chats whose only message came as the chat was made", () => {
    const picked = oneMessageChats(
      [
        chat("hi"),
        chat("talked", { lastUserMessageAt: new Date(now - 2 * hour) }),
        chat("fresh", { lastActivityAt: new Date(now - 10 * 60_000) }),
        chat("working", { status: "running" }),
        chat("asking", {
          pendingPermissions: [{} as Agent["pendingPermissions"][number]],
        }),
        chat("never", { lastUserMessageAt: null }),
      ],
      now,
    );
    expect(picked.map((entry) => entry.id)).toEqual(["hi"]);
  });
});
