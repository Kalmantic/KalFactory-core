import { describe, expect, it } from "vitest";
import {
  backAddProjectPage,
  chooseAddProjectHost,
  currentAddProjectPage,
  moveAddProjectActiveIndex,
  moveAddProjectSelection,
  openAddProjectFlow,
  openDirectorySearchPage,
  openGithubLocationPage,
  openNewDirectoryNamePage,
  openNewDirectoryParentPage,
  setAddProjectActiveIndex,
  setAddProjectPageInput,
  setNewDirectoryName,
  type AddProjectHost,
} from "./model";
import {
  addProjectMethodEmptyText,
  addProjectPageEmptyText,
  buildAddProjectMethods,
  buildCloneLocationOptions,
  buildManualGithubRepositoryChoices,
  buildSuggestedParentDirectories,
} from "./options";

const HOST: AddProjectHost = {
  serverId: "host-1",
  label: "Local",
  canAddProject: true,
  canBrowse: true,
  canCloneGithubRepositories: true,
  canSearchGithubRepositories: true,
  canCreateDirectory: true,
};

describe("Add Project navigation", () => {
  it("skips a single connected host without adding it to history", () => {
    const state = openAddProjectFlow({ hosts: [HOST] });

    expect(currentAddProjectPage(state)).toEqual({
      kind: "method",
      hostId: "host-1",
      activeIndex: 0,
      error: null,
      isSubmitting: false,
    });
    expect(backAddProjectPage(state)).toBeNull();
  });

  it("opens folder search when the start intent is a path", () => {
    const state = openAddProjectFlow({ hosts: [HOST], intent: "directory-search" });

    expect(currentAddProjectPage(state)).toMatchObject({
      kind: "directory-search",
      hostId: "host-1",
      query: "",
      isSubmitting: false,
    });
    expect(backAddProjectPage(state)).toBeNull();
  });

  it("opens a named project form with a usable home location", () => {
    const state = openAddProjectFlow({
      hosts: [HOST],
      intent: "new-directory",
      suggestedName: "My app",
    });

    expect(currentAddProjectPage(state)).toMatchObject({
      kind: "new-directory-name",
      hostId: "host-1",
      name: "My app",
      parentPath: "~",
    });
  });

  it("opens the method page when the start intent is the native file picker", () => {
    const state = openAddProjectFlow({ hosts: [HOST], intent: "browse" });

    expect(currentAddProjectPage(state)).toMatchObject({
      kind: "method",
      hostId: "host-1",
    });
  });

  it("continues to the start intent after choosing a host", () => {
    const secondHost = { ...HOST, serverId: "host-2", label: "Remote" };
    let state = openAddProjectFlow({ hosts: [HOST, secondHost], intent: "directory-search" });
    state = chooseAddProjectHost(state, secondHost.serverId);

    expect(currentAddProjectPage(state)).toMatchObject({
      kind: "directory-search",
      hostId: "host-2",
    });
  });

  it("restores page input and selection after Back", () => {
    const secondHost = { ...HOST, serverId: "host-2", label: "Remote" };
    let state = openAddProjectFlow({ hosts: [HOST, secondHost] });
    state = setAddProjectPageInput(state, "rem");
    state = setAddProjectActiveIndex(state, 1);
    state = chooseAddProjectHost(state, secondHost.serverId);
    state = openDirectorySearchPage(state, secondHost.serverId);

    state = backAddProjectPage(state) ?? state;
    state = backAddProjectPage(state) ?? state;

    expect(currentAddProjectPage(state)).toEqual({
      kind: "host",
      query: "rem",
      activeIndex: 1,
      error: null,
    });
  });

  it("wraps keyboard selection in both directions", () => {
    expect(moveAddProjectActiveIndex(2, 3, "next")).toBe(0);
    expect(moveAddProjectActiveIndex(0, 3, "previous")).toBe(2);
    expect(moveAddProjectSelection(0, [true, false, true], "next")).toBe(2);
  });

  it("restores a directory name after returning to and reselecting its parent", () => {
    let state = openAddProjectFlow({ hosts: [HOST] });
    state = openNewDirectoryParentPage(state, HOST.serverId);
    state = openNewDirectoryNamePage(state, HOST.serverId, "~/dev");
    state = setNewDirectoryName(state, "command-center");
    state = backAddProjectPage(state) ?? state;
    state = openNewDirectoryNamePage(state, HOST.serverId, "~/dev");

    expect(currentAddProjectPage(state)).toMatchObject({
      kind: "new-directory-name",
      parentPath: "~/dev",
      name: "command-center",
    });
  });

  it("restores the GitHub destination query and active parent when reopening a repository", () => {
    const repository = {
      id: "repo-1",
      nameWithOwner: "openkals/openkals",
      cloneUrl: "git@github.com:openkals/openkals.git",
      description: null,
      visibility: "public",
      updatedAt: null,
    };
    let state = openAddProjectFlow({ hosts: [HOST] });
    state = openGithubLocationPage(state, HOST.serverId, repository);
    state = setAddProjectPageInput(state, "~/dev");
    state = setAddProjectActiveIndex(state, 2);
    state = backAddProjectPage(state) ?? state;
    state = openGithubLocationPage(state, HOST.serverId, repository);

    expect(currentAddProjectPage(state)).toMatchObject({
      kind: "github-location",
      query: "~/dev",
      activeIndex: 2,
    });
  });
});

describe("Add Project options", () => {
  it("never suggests an internal git worktree directory as a project location", () => {
    const parents = buildSuggestedParentDirectories([
      "/work/app/.git/openkals-worktrees/run",
      "/work/website",
    ]);
    expect(parents).toContain("/work");
    expect(parents.some((path) => path.includes(".git"))).toBe(false);
  });
  it("hides every mutating method when the host lacks stable project identity", () => {
    const outdatedHost = { ...HOST, canAddProject: false };

    expect(buildAddProjectMethods(outdatedHost)).toEqual([]);
    expect(addProjectMethodEmptyText(outdatedHost)).toBe("Update the host to use Add Project.");
  });

  it("tells the user to type a path when folder search or new directory has no matches", () => {
    expect(addProjectPageEmptyText("directory-search", HOST)).toBe(
      "Paste a folder path, or a folder name in your home directory",
    );
    expect(addProjectPageEmptyText("new-directory-parent", HOST)).toBe(
      "Enter a parent folder path, like ~/work",
    );
  });

  it("offers Open folder first when the host can use the native file picker", () => {
    expect(buildAddProjectMethods(HOST).map((method) => method.id)).toEqual([
      "browse",
      "directory-search",
      "github",
      "new-directory",
    ]);
    expect(buildAddProjectMethods(HOST)[0]).toEqual({
      id: "browse",
      label: "Open folder",
      description: "Choose or create a folder in the file picker",
    });
  });

  it("keeps host-upgrade methods discoverable while hiding local-only Browse", () => {
    expect(
      buildAddProjectMethods({
        ...HOST,
        canBrowse: false,
        canCloneGithubRepositories: false,
        canSearchGithubRepositories: false,
        canCreateDirectory: false,
      }),
    ).toEqual([
      {
        id: "directory-search",
        label: "Find a folder",
        description: "Find a project folder on Local",
      },
      {
        id: "github",
        label: "Clone from GitHub",
        description: "Update this host to clone GitHub repositories",
        disabled: true,
      },
      {
        id: "new-directory",
        label: "Create a project folder",
        description: "Update this host to create directories",
        disabled: true,
      },
    ]);
  });

  it("offers manual URL and protocol-specific owner/repo clone choices", () => {
    expect(buildManualGithubRepositoryChoices("git@github.com:openkals/openkals.git")).toEqual([
      expect.objectContaining({
        id: "manual:git@github.com:openkals/openkals.git",
        nameWithOwner: "openkals/openkals",
        cloneUrl: "git@github.com:openkals/openkals.git",
      }),
    ]);
    expect(buildManualGithubRepositoryChoices("openkals/openkals")).toEqual([
      expect.objectContaining({ cloneProtocol: "https", cloneUrl: "openkals/openkals" }),
      expect.objectContaining({ cloneProtocol: "ssh", cloneUrl: "openkals/openkals" }),
    ]);
    expect(buildManualGithubRepositoryChoices("openkals")).toEqual([]);
  });

  it("shows final clone paths while retaining parent paths as values", () => {
    expect(
      buildCloneLocationOptions({
        parents: ["~/dev", "~/workspace"],
        repositoryName: "openkals",
        existingPaths: ["~/workspace/openkals"],
      }),
    ).toEqual([
      {
        id: "~/dev",
        path: "~/dev",
        displayPath: "~/dev/openkals",
        secondaryText: "Parent directory: ~/dev",
        disabled: false,
      },
      {
        id: "~/workspace",
        path: "~/workspace",
        displayPath: "~/workspace/openkals",
        secondaryText: "Already exists",
        disabled: true,
      },
    ]);
  });

  it("shows equivalent absolute-home and tilde destinations only once", () => {
    expect(
      buildCloneLocationOptions({
        parents: ["/Users/developer/dev", "~/dev"],
        repositoryName: "dotfiles",
        existingPaths: [],
      }),
    ).toEqual([
      {
        id: "/Users/developer/dev",
        path: "/Users/developer/dev",
        displayPath: "/Users/developer/dev/dotfiles",
        secondaryText: "Parent directory: /Users/developer/dev",
        disabled: false,
      },
    ]);
  });
});
