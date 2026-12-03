import type { AttachedPullRequest } from "./run-mode";

/** Where Work on a PR clones a repository it has no checkout of. */
export const PULL_REQUEST_CLONE_PARENT = "~/Projects";

const PULL_REQUEST_URL =
  /https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/pull\/(\d+)(?=[/?#\s]|$)/i;
const EXISTING_CHECKOUT = /Checkout path already exists:\s*(.+)$/;

export interface PullRequestLink {
  owner: string;
  name: string;
  number: number;
  url: string;
}

/** The first github.com pull request link in a message, whatever repository it is in. */
export function pullRequestLink(text: string): PullRequestLink | null {
  const match = PULL_REQUEST_URL.exec(text);
  if (!match) return null;
  const [url, owner, name, number] = match;
  if (!url || !owner || !name || !number) return null;
  return { owner, name, number: Number(number), url };
}

export interface KnownProject {
  projectKey?: string | null;
  projectRootPath: string;
}

/** The host keys a git project by its remote: `remote:github.com/owner/name`. */
export function projectForPullRequest<T extends KnownProject>(
  projects: Iterable<T>,
  link: PullRequestLink,
): T | null {
  const key = `remote:github.com/${link.owner}/${link.name}`.toLowerCase();
  for (const project of projects) {
    if (project.projectKey?.toLowerCase() === key) return project;
  }
  return null;
}

export interface PullRequestFolderClient {
  cloneGithubProject(input: { repo: string; targetDirectory: string }): Promise<{
    checkoutPath?: string | null;
    project: unknown;
    error: string | null;
  }>;
  addProject(cwd: string): Promise<{ project?: unknown; error?: string | null }>;
}

export type PullRequestFolderResult =
  | {
      ok: true;
      cwd: string;
      /** Set when the folder was cloned or added, so the caller can register it. */
      project: unknown;
      remoteUrl: string;
      pullRequest: AttachedPullRequest;
    }
  | { ok: false; message: string };

/**
 * Work on a PR opens the pull request's own repository: the checkout the host
 * already knows, or a fresh clone in ~/Projects when it has none.
 */
export async function resolvePullRequestFolder(input: {
  message: string;
  projects: Iterable<KnownProject>;
  client: PullRequestFolderClient;
}): Promise<PullRequestFolderResult> {
  const link = pullRequestLink(input.message);
  if (!link) {
    return {
      ok: false,
      message: "Paste the pull request link, or pick the folder of its repository.",
    };
  }
  const remoteUrl = `https://github.com/${link.owner}/${link.name}`;
  const pullRequest = { number: link.number, title: link.url, url: link.url };
  const known = projectForPullRequest(input.projects, link);
  if (known) {
    return { ok: true, cwd: known.projectRootPath, project: null, remoteUrl, pullRequest };
  }
  const cloned = await input.client.cloneGithubProject({
    repo: `${link.owner}/${link.name}`,
    targetDirectory: PULL_REQUEST_CLONE_PARENT,
  });
  if (cloned.project && cloned.checkoutPath) {
    return { ok: true, cwd: cloned.checkoutPath, project: cloned.project, remoteUrl, pullRequest };
  }
  // A folder of that name is there but the host does not know it yet: add it.
  const existing = cloned.error ? EXISTING_CHECKOUT.exec(cloned.error)?.[1]?.trim() : undefined;
  if (existing) {
    const added = await input.client.addProject(existing);
    if (added.project) {
      return { ok: true, cwd: existing, project: added.project, remoteUrl, pullRequest };
    }
    return { ok: false, message: added.error ?? `Could not open ${existing}.` };
  }
  return {
    ok: false,
    message: cloned.error ?? `Could not clone ${link.owner}/${link.name}.`,
  };
}
