import { join } from "node:path";

import { getopenKalsWorktreesRoot, isopenKalsOwnedWorktreeCwd } from "../../utils/worktree.js";
import {
  archiveByScope,
  resolveWorkspaceIdAtPath,
  type ArchiveDependencies,
  type ArchiveScope,
} from "../workspace-archive-service.js";
import type {
  CreateopenKalsWorktreeInput,
  CreateopenKalsWorktreeResult,
} from "../openkals-worktree-service.js";
import { toWorktreeWireError, type WorktreeWireError } from "../worktree-errors.js";
import type { WorkspaceGitService, WorkspaceGitWorktreeInfo } from "../workspace-git-service.js";

export interface ListopenKalsWorktreesCommandDependencies {
  workspaceGitService: Pick<WorkspaceGitService, "listWorktrees">;
}

export interface ListopenKalsWorktreesCommandInput {
  cwd: string;
  reason?: string;
}

export async function listopenKalsWorktreesCommand(
  dependencies: ListopenKalsWorktreesCommandDependencies,
  input: ListopenKalsWorktreesCommandInput,
): Promise<WorkspaceGitWorktreeInfo[]> {
  if (input.reason) {
    return dependencies.workspaceGitService.listWorktrees(input.cwd, { reason: input.reason });
  }
  return dependencies.workspaceGitService.listWorktrees(input.cwd);
}

type CreateopenKalsWorktreeWorkflow<Result extends CreateopenKalsWorktreeResult> = (
  input: CreateopenKalsWorktreeInput,
) => Promise<Result>;

export interface CreateopenKalsWorktreeCommandDependencies<
  Result extends CreateopenKalsWorktreeResult = CreateopenKalsWorktreeResult,
> {
  openkalsHome?: string;
  worktreesRoot?: string;
  createopenKalsWorktreeWorkflow?: CreateopenKalsWorktreeWorkflow<Result>;
}

export type CreateopenKalsWorktreeCommandInput = Omit<
  CreateopenKalsWorktreeInput,
  "openkalsHome" | "runSetup"
> & {
  openkalsHome?: string;
  worktreesRoot?: string;
};

export type CreateopenKalsWorktreeCommandResult<Result extends CreateopenKalsWorktreeResult> =
  | {
      ok: true;
      createdWorktree: Result;
    }
  | {
      ok: false;
      error: WorktreeWireError;
      cause: unknown;
    };

export async function createopenKalsWorktreeCommand<Result extends CreateopenKalsWorktreeResult>(
  dependencies: CreateopenKalsWorktreeCommandDependencies<Result>,
  input: CreateopenKalsWorktreeCommandInput,
): Promise<CreateopenKalsWorktreeCommandResult<Result>> {
  try {
    if (!dependencies.createopenKalsWorktreeWorkflow) {
      throw new Error("openKals worktree service is not configured");
    }

    const createdWorktree = await dependencies.createopenKalsWorktreeWorkflow({
      ...input,
      runSetup: false,
      openkalsHome: input.openkalsHome ?? dependencies.openkalsHome,
      worktreesRoot: input.worktreesRoot ?? dependencies.worktreesRoot,
    });
    return { ok: true, createdWorktree };
  } catch (error) {
    return {
      ok: false,
      error: toWorktreeWireError(error),
      cause: error,
    };
  }
}

export interface ArchiveCommandDependencies extends Omit<
  ArchiveDependencies,
  "workspaceGitService"
> {
  workspaceGitService: Pick<WorkspaceGitService, "getSnapshot" | "listWorktrees">;
}

export interface ArchiveCommandInput {
  requestId: string;
  repoRoot?: string | null;
  worktreePath?: string;
  worktreeSlug?: string;
  branchName?: string;
  workspaceId?: string;
  scope?: ArchiveScope["kind"];
}

export type ArchiveCommandResult =
  | {
      ok: true;
      removedAgents: string[];
    }
  | {
      ok: false;
      code: "NOT_ALLOWED";
      message: string;
      removedAgents: [];
    };

export async function archiveCommand(
  dependencies: ArchiveCommandDependencies,
  input: ArchiveCommandInput,
): Promise<ArchiveCommandResult> {
  const targetPath = await resolveArchiveTarget(dependencies, input);
  const scope = input.scope ?? "workspace";
  const ownership = await isopenKalsOwnedWorktreeCwd(targetPath, {
    openkalsHome: dependencies.openkalsHome,
    worktreesRoot: dependencies.openkalsWorktreesBaseRoot,
  });

  if (scope === "worktree") {
    if (!ownership.allowed) {
      return {
        ok: false,
        code: "NOT_ALLOWED",
        message: "Worktree is not a openKals-owned worktree",
        removedAgents: [],
      };
    }

    const result = await archiveByScope(dependencies, {
      scope: { kind: "worktree", targetPath },
      requestId: input.requestId,
    });

    return {
      ok: true,
      removedAgents: result.archivedAgentIds,
    };
  }

  const workspaceId =
    input.workspaceId ?? (await resolveWorkspaceIdAtPath(dependencies, targetPath));

  if (!workspaceId) {
    dependencies.sessionLogger?.warn(
      { targetPath },
      "Could not resolve workspace for archive; skipping",
    );
    return {
      ok: true,
      removedAgents: [],
    };
  }

  const result = await archiveByScope(dependencies, {
    scope: { kind: "workspace", workspaceId },
    requestId: input.requestId,
  });

  return {
    ok: true,
    removedAgents: result.archivedAgentIds,
  };
}

async function resolveArchiveTarget(
  dependencies: ArchiveCommandDependencies,
  input: ArchiveCommandInput,
): Promise<string> {
  const repoRoot = input.repoRoot ?? null;
  if (input.worktreePath) {
    return input.worktreePath;
  }

  if (input.worktreeSlug) {
    if (!repoRoot) {
      throw new Error("repoRoot is required when worktreeSlug is supplied");
    }
    return resolveWorktreeSlugPath(dependencies, repoRoot, input.worktreeSlug);
  }

  if (repoRoot && input.branchName) {
    const worktrees = await dependencies.workspaceGitService.listWorktrees(repoRoot);
    const match = worktrees.find((entry) => entry.branchName === input.branchName);
    if (!match) {
      throw new Error(`openKals worktree not found for branch ${input.branchName}`);
    }
    return match.path;
  }

  throw new Error("worktreePath, worktreeSlug, or repoRoot+branchName is required");
}

async function resolveWorktreeSlugPath(
  dependencies: ArchiveCommandDependencies,
  repoRoot: string,
  worktreeSlug: string,
): Promise<string> {
  const worktreesRoot = await getopenKalsWorktreesRoot(
    repoRoot,
    dependencies.openkalsHome,
    dependencies.openkalsWorktreesBaseRoot,
  );
  return join(worktreesRoot, worktreeSlug);
}
