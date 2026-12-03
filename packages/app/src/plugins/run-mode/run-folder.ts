import { factoryRunName } from "./factory-run-launch";

/** Where a new Factory project is made when the user has not picked a folder. */
export const NEW_PROJECT_PARENTS = ["~/Projects", "~"] as const;
const NAME_LIMIT = 16;

export interface RunFolderClient {
  createProjectDirectory(input: { parentPath: string; name: string }): Promise<{
    directoryPath: string | null;
    project: unknown;
    error: string | null;
    errorCode: string | null;
  }>;
}

export type RunFolderResult =
  | { ok: true; cwd: string; project: unknown }
  | { ok: false; message: string };

/** `click-counter`, then `click-counter-2`, … always within 16 characters. */
export function runFolderNames(goal: string, count = 9): string[] {
  const base = factoryRunName(goal) ?? "new-project";
  const names = [base];
  for (let n = 2; n <= count; n++) {
    const suffix = `-${n}`;
    names.push(`${base.slice(0, NAME_LIMIT - suffix.length).replace(/-+$/, "")}${suffix}`);
  }
  return names;
}

/**
 * Build Something New makes its project folder when the message is sent: named
 * from the goal, in ~/Projects (or the home folder when there is none), with a
 * number when the name is taken.
 */
export async function createRunFolder(input: {
  goal: string;
  client: RunFolderClient;
}): Promise<RunFolderResult> {
  for (const parentPath of NEW_PROJECT_PARENTS) {
    for (const name of runFolderNames(input.goal)) {
      const payload = await input.client.createProjectDirectory({ parentPath, name });
      if (payload.project && payload.directoryPath) {
        return { ok: true, cwd: payload.directoryPath, project: payload.project };
      }
      if (payload.errorCode === "directory_exists") continue;
      if (payload.errorCode === "parent_directory_not_found") break;
      return {
        ok: false,
        message: payload.error ?? "Factory could not create the project folder.",
      };
    }
  }
  return { ok: false, message: "Factory could not find a free name for the project folder." };
}
