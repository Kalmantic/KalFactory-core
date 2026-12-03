import { parseGithubRef } from "@/utils/github-refs";

/**
 * What a message in the conversation starts.
 *
 * `agent` is an ordinary conversation. `factory` starts a Factory run. `pr`
 * starts a run against a pull request.
 */
export type RunMode = "agent" | "factory" | "pr";

export const RUN_MODES: readonly RunMode[] = ["agent", "factory", "pr"];

export const RUN_MODE_LABEL: Record<RunMode, string> = {
  agent: "Agent",
  factory: "Factory",
  pr: "PR",
};

/**
 * An explicit request to build something. The pattern is narrow on purpose: an
 * ordinary question that happens to contain "build" must not move the
 * conversation into a Factory run.
 */
const FACTORY_REQUEST_PATTERN =
  /\b(build|create|make|ship|design)\s+(me\s+)?(an?\s+|the\s+)?(app|application|product|website|web app|service|api|dashboard|tool|game)\b/i;

export interface RunModeDetectionInput {
  text: string;
  remoteUrl?: string | null;
  /** The composer already resolved a pasted pull request into an attachment. */
  hasPullRequestAttachment?: boolean;
}

/**
 * The mode a message suggests. A pull request is certain, so it wins. A build
 * request is probable, so it is only read from an explicit sentence. Anything
 * else stays an ordinary conversation.
 */
export function detectRunMode(input: RunModeDetectionInput): RunMode {
  if (input.hasPullRequestAttachment) return "pr";
  const ref = parseGithubRef(input.text, input.remoteUrl ?? null);
  if (ref?.kind === "pull") return "pr";
  if (FACTORY_REQUEST_PATTERN.test(input.text)) return "factory";
  return "agent";
}

/** A run mode named in a route. Anything else opens an ordinary chat. */
export function parseRunMode(value: unknown): RunMode {
  return value === "factory" || value === "pr" ? value : "agent";
}

export function isFactoryRunMode(mode: RunMode): boolean {
  return mode === "factory" || mode === "pr";
}

export interface AttachedPullRequest {
  number: number;
  title: string;
  url: string;
}

/** The pull request the composer attached, from its picker or a pasted link. */
export function attachedPullRequest(
  attachments: readonly { kind: string; item?: unknown }[],
): AttachedPullRequest | null {
  for (const attachment of attachments) {
    if (attachment.kind !== "forge_change_request" && attachment.kind !== "github_pr") continue;
    const item = attachment.item as Partial<AttachedPullRequest> | undefined;
    if (
      typeof item?.number === "number" &&
      typeof item.url === "string" &&
      typeof item.title === "string"
    ) {
      return { number: item.number, title: item.title, url: item.url };
    }
  }
  return null;
}

/** The composer resolves a pasted pull request into an attachment. */
export function hasPullRequestAttachment(attachments: readonly { kind: string }[]): boolean {
  return attachments.some(
    (attachment) => attachment.kind === "forge_change_request" || attachment.kind === "github_pr",
  );
}
