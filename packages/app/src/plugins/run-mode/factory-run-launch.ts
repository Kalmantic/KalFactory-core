import { parseGithubRef } from "@/utils/github-refs";
import type { AttachedPullRequest } from "./run-mode";

export const FACTORY_PLUGIN_ID = "software-factory";
export const FACTORY_INTAKE_PANEL_ID = "factory-planning";

const PREPARE_POLL_INTERVAL_MS = 1_000;
const PREPARE_POLL_TIMEOUT_MS = 10 * 60_000;

export interface FactoryRunLauncherClient {
  invokePluginRpc(pluginId: string, method: string, input: unknown): Promise<unknown>;
}

export interface FactoryRunLaunchInput {
  mode: "factory" | "pr";
  text: string;
  cwd: string;
  remoteUrl: string | null;
  projectId: string | null;
  documents: readonly { fileName: string; sourcePath: string }[];
  /** A pull request the composer attached. A link in the text is read first. */
  pullRequest?: AttachedPullRequest | null;
  /**
   * The model the composer has selected, as `provider/model`. The planner runs
   * on it when it is available; a fast model makes a small build fast.
   */
  plannerBinding?: string | null;
}

export interface FactoryRunLaunchResult {
  ok: boolean;
  code: string | null;
  message: string | null;
  workspaceId: string | null;
}

export interface FactoryPrepareInput {
  requestId: string;
  title: string;
  shortGoal: string;
  preferredPlannerProvider?: string;
  project:
    | { kind: "existing"; cwd: string; projectId?: string }
    | {
        kind: "pull_request";
        cwd: string;
        projectId: string;
        pullRequest: { number: number; title: string; url: string };
      };
}

function plannerPreference(input: FactoryRunLaunchInput): { preferredPlannerProvider?: string } {
  const binding = input.plannerBinding?.trim();
  return binding ? { preferredPlannerProvider: binding } : {};
}

const URL_PATTERN = /https?:\/\/\S+/g;

const NAME_LIMIT = 16;
const NAME_FILLER = new Set(
  (
    "a an the me my our us we i you it its this that these those to for of in on at by with " +
    "and or but from into as is are be please can could would should will just keep make " +
    "build create ship design develop write add new simple small tiny little quick single page " +
    "one tool app application product website web site service api dashboard thing project " +
    "no dependencies dependency index html css js using use"
  ).split(" "),
);

/**
 * A short name a run can carry when the user did not name it: the product
 * words of the goal, at most 16 characters, joined by hyphens.
 * "Build me a tool: a single-page click counter" → "click-counter".
 */
export function factoryRunName(text: string): string | null {
  const words = text
    .replace(URL_PATTERN, " ")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1 && !NAME_FILLER.has(word));
  let name = "";
  for (const word of words) {
    const next = name ? `${name}-${word}` : word;
    if (next.length > NAME_LIMIT) break;
    name = next;
  }
  if (!name && words[0]) name = words[0].slice(0, NAME_LIMIT);
  return name || null;
}

/** The first line of the message names the run; a pasted link is not a name. */
export function factoryRunTitle(text: string): string {
  const firstLine = text
    .split("\n")
    .map((line) => line.replace(URL_PATTERN, "").trim())
    .find((line) => line.length > 0);
  return (firstLine ?? "Factory run").slice(0, 80);
}

/** A pull request run is named after the pull request. */
function pullRequestRunTitle(pullRequest: AttachedPullRequest): string {
  const named = pullRequest.title.trim();
  if (named.length > 0 && !/^https?:\/\//.test(named)) {
    return `${named} (#${pullRequest.number})`.slice(0, 80);
  }
  return `Pull request #${pullRequest.number}`;
}

/**
 * The prepare request for a run started from the conversation. A pull request
 * needs the resolved pull request; a Factory run needs the project it works in.
 */
export function buildFactoryPrepareInput(
  input: FactoryRunLaunchInput,
  requestId: string,
): FactoryPrepareInput | { error: string } {
  const title = factoryRunTitle(input.text);
  if (input.mode === "pr") {
    const ref = parseGithubRef(input.text, input.remoteUrl);
    const pullRequest =
      ref?.kind === "pull"
        ? { number: ref.number, title: ref.url, url: ref.url }
        : (input.pullRequest ?? null);
    if (!pullRequest) {
      return { error: "Paste or attach the pull request to start a pull request run." };
    }
    if (!input.projectId) {
      return { error: "Open the pull request from its project so Factory can find it." };
    }
    return {
      requestId,
      title: pullRequestRunTitle(input.pullRequest ?? pullRequest),
      shortGoal: input.text,
      ...plannerPreference(input),
      project: {
        kind: "pull_request",
        cwd: input.cwd,
        projectId: input.projectId,
        pullRequest,
      },
    };
  }
  return {
    requestId,
    title: factoryRunName(input.text) ?? title,
    shortGoal: input.text,
    ...plannerPreference(input),
    project: {
      kind: "existing",
      cwd: input.cwd,
      ...(input.projectId ? { projectId: input.projectId } : {}),
    },
  };
}

function readRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function readPrepareJobResult(value: unknown): FactoryRunLaunchResult {
  const job = readRecord(value);
  if (!job) {
    return {
      ok: false,
      code: "factory_prepare_failed",
      message: "Factory did not answer.",
      workspaceId: null,
    };
  }
  if (job.ok !== true) {
    return {
      ok: false,
      code: readString(job.code) ?? "factory_prepare_failed",
      message: readString(job.message) ?? "Factory could not prepare this run.",
      workspaceId: null,
    };
  }
  const status = readString(job.status);
  if (status === "failed" || status === "missing") {
    return {
      ok: false,
      code: "factory_prepare_failed",
      message: readString(job.message) ?? "Factory could not prepare this run.",
      workspaceId: null,
    };
  }
  const result = readRecord(job.result);
  const workspaceId = readString(result?.workspaceId);
  if (!workspaceId) {
    return {
      ok: false,
      code: "factory_prepare_failed",
      message: "Factory prepared the run without a workspace.",
      workspaceId: null,
    };
  }
  return { ok: true, code: null, message: null, workspaceId };
}

function readStartResult(value: unknown): { ok: true } | FactoryRunLaunchResult {
  const job = readRecord(value);
  if (!job || job.ok !== true) return readPrepareJobResult(value);
  const status = readString(job.status);
  if (status === "complete" || status === "failed" || status === "missing") {
    return readPrepareJobResult(value);
  }
  return { ok: true };
}

function sameDirectory(left: string, right: string): boolean {
  const a = left.trim().replace(/[\\/]+$/, "");
  const b = right.trim().replace(/[\\/]+$/, "");
  return a.length > 0 && a === b;
}

/**
 * The project a run belongs to. A pull request run needs it; a Factory run in
 * the current project does not.
 */
export async function resolveProjectIdForCwd(
  client: {
    listProjects(): Promise<{
      projects: readonly { projectId: string; projectRootPath: string }[];
    }>;
  },
  cwd: string,
): Promise<string | null> {
  try {
    const payload = await client.listProjects();
    const match = payload.projects.find((project) => sameDirectory(project.projectRootPath, cwd));
    return match?.projectId ?? null;
  } catch {
    return null;
  }
}

export async function launchFactoryRun(
  input: FactoryRunLaunchInput,
  client: FactoryRunLauncherClient,
  options: { requestId: string; now?: () => number; sleep?: (ms: number) => Promise<void> },
): Promise<FactoryRunLaunchResult> {
  const requestId = options.requestId;
  const prepared = buildFactoryPrepareInput(input, requestId);
  if ("error" in prepared) {
    return { ok: false, code: "factory_prepare_input", message: prepared.error, workspaceId: null };
  }
  const now = options.now ?? (() => Date.now());
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  try {
    const started = await client.invokePluginRpc(
      FACTORY_PLUGIN_ID,
      "factory.intake.prepare_start",
      prepared,
    );
    const startResult = readStartResult(started);
    if (!startResult.ok) return startResult;
    const deadline = now() + PREPARE_POLL_TIMEOUT_MS;
    while (now() < deadline) {
      const status = await client.invokePluginRpc(
        FACTORY_PLUGIN_ID,
        "factory.intake.prepare_status",
        {
          cwd: input.cwd,
          requestId,
        },
      );
      const job = readRecord(status);
      const state = readString(job?.status);
      if (state === "complete" || state === "failed" || state === "missing") {
        return readPrepareJobResult(status);
      }
      await sleep(PREPARE_POLL_INTERVAL_MS);
    }
    return {
      ok: false,
      code: "factory_prepare_timeout",
      message: "Factory is still preparing this run. Check the planning panel.",
      workspaceId: null,
    };
  } catch (error) {
    return {
      ok: false,
      code: "factory_prepare_failed",
      message: error instanceof Error ? error.message : "Factory could not prepare this run.",
      workspaceId: null,
    };
  }
}
