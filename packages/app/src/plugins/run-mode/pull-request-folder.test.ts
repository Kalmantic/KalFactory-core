import { describe, expect, it } from "vitest";
import {
  pullRequestLink,
  resolvePullRequestFolder,
  type PullRequestFolderClient,
} from "./pull-request-folder";

function client(clone: { checkoutPath?: string; error?: string }): PullRequestFolderClient & {
  calls: string[];
} {
  const calls: string[] = [];
  return {
    calls,
    async cloneGithubProject({ repo, targetDirectory }) {
      calls.push(`clone ${repo} into ${targetDirectory}`);
      return clone.checkoutPath
        ? { checkoutPath: clone.checkoutPath, project: { projectId: "prj_new" }, error: null }
        : { checkoutPath: null, project: null, error: clone.error ?? "no" };
    },
    async addProject(cwd) {
      calls.push(`add ${cwd}`);
      return { project: { projectId: "prj_added" }, error: null };
    },
  };
}

const MESSAGE = "Review https://github.com/Acme/web-app/pull/42 and check the tests";

describe("the folder Work on a PR opens", () => {
  it("reads a pull request link from any repository", () => {
    expect(pullRequestLink(MESSAGE)).toEqual({
      owner: "Acme",
      name: "web-app",
      number: 42,
      url: "https://github.com/Acme/web-app/pull/42",
    });
    expect(pullRequestLink("https://github.com/acme/web-app/issues/3")).toBeNull();
  });

  it("is the checkout the host already has of that repository", async () => {
    const fake = client({});
    const result = await resolvePullRequestFolder({
      message: MESSAGE,
      projects: [
        { projectKey: "remote:github.com/acme/other", projectRootPath: "/p/other" },
        { projectKey: "remote:github.com/acme/web-app", projectRootPath: "/p/web-app" },
      ],
      client: fake,
    });
    expect(result).toMatchObject({
      ok: true,
      cwd: "/p/web-app",
      remoteUrl: "https://github.com/Acme/web-app",
      pullRequest: { number: 42 },
    });
    expect(fake.calls).toEqual([]);
  });

  it("is a fresh clone in ~/Projects when the host has none", async () => {
    const fake = client({ checkoutPath: "/home/u/Projects/web-app" });
    const result = await resolvePullRequestFolder({ message: MESSAGE, projects: [], client: fake });
    expect(result).toMatchObject({ ok: true, cwd: "/home/u/Projects/web-app" });
    expect(fake.calls).toEqual(["clone Acme/web-app into ~/Projects"]);
  });

  it("adds a folder that is already there but unknown to the host", async () => {
    const fake = client({ error: "Checkout path already exists: /home/u/Projects/web-app" });
    const result = await resolvePullRequestFolder({ message: MESSAGE, projects: [], client: fake });
    expect(result).toMatchObject({ ok: true, cwd: "/home/u/Projects/web-app" });
    expect(fake.calls.at(-1)).toBe("add /home/u/Projects/web-app");
  });

  it("asks for the link when the message has none", async () => {
    const result = await resolvePullRequestFolder({
      message: "fix the flaky test",
      projects: [],
      client: client({}),
    });
    expect(result.ok).toBe(false);
  });
});
