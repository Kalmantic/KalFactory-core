import { describe, expect, it } from "vitest";
import {
  resolveSidebarWorkspaceAccessibilityLabel,
  resolveSidebarWorkspacePrimaryLabel,
  sidebarWorkspaceSurface,
} from "@/components/sidebar/sidebar-workspace-title";

describe("resolveSidebarWorkspacePrimaryLabel", () => {
  it("preserves user-authored names containing the previous panel name", () => {
    const input = {
      workspace: {
        name: "Agent Squad migration",
        projectName: "My project",
        currentBranch: "main",
        workspaceDirectory: "/projects/example",
      },
      workspaceTitleSource: "title" as const,
      surface: "factory" as const,
    };
    expect(resolveSidebarWorkspacePrimaryLabel(input)).toBe("Agent Squad migration");
    expect(resolveSidebarWorkspacePrimaryLabel({ ...input, nestedUnderProject: true })).toBe(
      "Squad · Agent Squad migration",
    );
  });
  it("recognizes explicit Factory panels in user-selected folders without guessing by name", () => {
    const input = {
      workspace: {
        name: "Little Wins",
        projectName: "Little Wins",
        currentBranch: "main",
        workspaceDirectory: "/projects/little-wins",
      },
      workspaceTitleSource: "title" as const,
      nestedUnderProject: true,
    };
    expect(resolveSidebarWorkspacePrimaryLabel({ ...input, surface: "factory" })).toBe(
      "Agent Squad",
    );
    expect(
      resolveSidebarWorkspacePrimaryLabel({
        ...input,
        workspace: { ...input.workspace, name: "Documentation refresh" },
        surface: "factory",
      }),
    ).toBe("Squad · Documentation refresh");
    expect(resolveSidebarWorkspacePrimaryLabel({ ...input, surface: "pr" })).toBe("PR work");
    expect(
      sidebarWorkspaceSurface([
        {
          kind: "plugin",
          pluginId: "software-factory",
          context: "workspace",
          panelId: "factory-floor",
        },
      ]),
    ).toBe("factory");
    expect(
      sidebarWorkspaceSurface([
        {
          kind: "plugin",
          pluginId: "software-factory",
          context: "workspace",
          panelId: "factory-pr",
        },
      ]),
    ).toBe("pr");
    expect(sidebarWorkspaceSurface([{ kind: "files" }])).toBe(null);
    expect(
      sidebarWorkspaceSurface([
        {
          kind: "plugin",
          pluginId: "other-plugin",
          context: "workspace",
          panelId: "factory-floor",
        },
      ]),
    ).toBe(null);
    expect(
      sidebarWorkspaceSurface([
        {
          kind: "plugin",
          pluginId: "software-factory",
          context: "workspace",
          panelId: "factory-pr",
        },
        {
          kind: "plugin",
          pluginId: "software-factory",
          context: "workspace",
          panelId: "factory-floor",
        },
      ]),
    ).toBe("factory");
    expect(
      sidebarWorkspaceSurface([
        {
          kind: "plugin",
          pluginId: "software-factory",
          context: "agent",
          agentId: "maker",
          panelId: "factory-floor",
        },
      ]),
    ).toBe(null);
  });
  it("uses Agent Squad below a named project without changing standalone labels", () => {
    const input = {
      workspace: {
        name: "Little Wins",
        title: "Little Wins",
        projectName: "Little Wins",
        currentBranch: "main",
        workspaceDirectory: "/Users/k/Factories/factory-20260826-1313-d865",
      },
      workspaceTitleSource: "title" as const,
    };
    expect(resolveSidebarWorkspacePrimaryLabel({ ...input, nestedUnderProject: true })).toBe(
      "Agent Squad",
    );
    expect(resolveSidebarWorkspacePrimaryLabel(input)).toBe("Little Wins");
  });

  it("distinguishes a repeated project title from its workspace or PR", () => {
    const input = {
      workspace: { name: "Little Wins", projectName: "Little Wins", currentBranch: "main" },
      workspaceTitleSource: "title" as const,
      nestedUnderProject: true,
    };
    expect(resolveSidebarWorkspacePrimaryLabel(input)).toBe("Workspace · main");
    expect(
      resolveSidebarWorkspacePrimaryLabel({
        ...input,
        workspace: { ...input.workspace, currentBranch: null },
      }),
    ).toBe("Workspace");
    expect(
      resolveSidebarWorkspacePrimaryLabel({
        ...input,
        workspace: { ...input.workspace, prHint: { number: 42 } },
      }),
    ).toBe("PR #42");
    expect(
      resolveSidebarWorkspacePrimaryLabel({
        ...input,
        workspace: { ...input.workspace, name: "Fix search" },
      }),
    ).toBe("Fix search");
    expect(resolveSidebarWorkspacePrimaryLabel({ ...input, nestedUnderProject: false })).toBe(
      "Little Wins",
    );
  });

  it("uses the workspace name in title mode", () => {
    const label = resolveSidebarWorkspacePrimaryLabel({
      workspace: { name: "Investigate search", currentBranch: "fix/search" },
      workspaceTitleSource: "title",
    });

    expect(label).toBe("Investigate search");
  });

  it("uses the branch name in branch mode", () => {
    const label = resolveSidebarWorkspacePrimaryLabel({
      workspace: { name: "Investigate search", currentBranch: "fix/search" },
      workspaceTitleSource: "branch",
    });

    expect(label).toBe("fix/search");
  });

  it("falls back to the workspace name in branch mode without a branch", () => {
    const label = resolveSidebarWorkspacePrimaryLabel({
      workspace: { name: "Local folder", currentBranch: null },
      workspaceTitleSource: "branch",
    });

    expect(label).toBe("Local folder");
  });

  it("names a Factory workspace after the Factory, not the product", () => {
    const label = resolveSidebarWorkspacePrimaryLabel({
      workspace: {
        name: "StarWorld",
        title: "StarWorld",
        currentBranch: "main",
        workspaceDirectory: "/Users/k/Factories/factory-20260826-1313-d865",
      },
      workspaceTitleSource: "title",
    });

    expect(label).toBe("StarWorld");
  });

  it("uses the Factory title when the workspace name is the disk slug", () => {
    const label = resolveSidebarWorkspacePrimaryLabel({
      workspace: {
        name: "factory-20260826-1313-d865",
        title: "FreeLancerToDo",
        currentBranch: "main",
        workspaceDirectory: "/Users/k/Factories/factory-20260826-1313-d865",
      },
      workspaceTitleSource: "title",
    });

    expect(label).toBe("FreeLancerToDo");
  });

  it("does not use git branch main as the Factory name", () => {
    const label = resolveSidebarWorkspacePrimaryLabel({
      workspace: {
        name: "main",
        title: null,
        currentBranch: "main",
        workspaceDirectory: "/Users/k/Factories/factory-20260826-1313-d865",
      },
      workspaceTitleSource: "title",
    });

    expect(label).toBe("open-Factory");
  });

  it("inherits the titled sibling's Factory name onto the selected clone", () => {
    const label = resolveSidebarWorkspacePrimaryLabel({
      workspace: {
        name: "main",
        title: null,
        currentBranch: "main",
        workspaceDirectory: "/Users/k/Factories/factory-20260826-1313-d865",
      },
      workspaceTitleSource: "title",
      siblingWorkspaces: [
        {
          name: "main",
          title: "TodoAPP for Designers",
          currentBranch: "main",
          workspaceDirectory: "/Users/k/Factories/factory-20260826-1313-d865",
        },
      ],
    });

    expect(label).toBe("TodoAPP for Designers");
  });
});

describe("resolveSidebarWorkspaceAccessibilityLabel", () => {
  it("announces a nested PR number once", () => {
    expect(
      resolveSidebarWorkspaceAccessibilityLabel({
        workspace: {
          name: "Project",
          projectName: "Project",
          currentBranch: "main",
          prHint: { number: 42 },
          statusBucket: "done",
        },
        nestedUnderProject: true,
        surface: "pr",
        workspaceTitleSource: "title",
        pullRequestLabel: "Pull request 42",
      }),
    ).toBe("PR #42");
  });
  it("includes the visible host badge with the workspace title", () => {
    const label = resolveSidebarWorkspaceAccessibilityLabel({
      workspace: { name: "Investigate search", currentBranch: "fix/search", statusBucket: "done" },
      workspaceTitleSource: "title",
      hostBadgeLabel: "Build host",
    });

    expect(label).toBe("Investigate search, Build host");
  });

  it("owns every visual row contributor in one accessible label", () => {
    const label = resolveSidebarWorkspaceAccessibilityLabel({
      workspace: {
        name: "Investigate search",
        currentBranch: "fix/search",
        statusBucket: "running",
      },
      workspaceTitleSource: "branch",
      leadingProjectName: "Search project",
      hostBadgeLabel: "Build host",
      pullRequestLabel: "Pull request 42",
      serviceLabel: "Service web running",
    });

    expect(label).toBe(
      "Search project, fix/search, Build host, Pull request 42, Service web running, Working",
    );
  });

  it("omits the idle status from the workspace label", () => {
    const label = resolveSidebarWorkspaceAccessibilityLabel({
      workspace: { name: "Investigate search", currentBranch: "fix/search", statusBucket: "done" },
      workspaceTitleSource: "title",
      leadingProjectName: "Search project",
      hostBadgeLabel: "Build host",
    });

    expect(label).toBe("Search project, Investigate search, Build host");
  });
});
