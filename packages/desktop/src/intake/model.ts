import { createHash } from "node:crypto";
import { z } from "zod";

export const IntakeSourceSchema = z.object({
  id: z.string().min(1),
  adapter: z.enum(["folder", "logs", "github", "linear"]),
  label: z.string().min(1),
  path: z.string().optional(),
  repo: z.string().optional(),
  /** Linear team id or team key. The API token stays in the secret store. */
  team: z.string().optional(),
});

export const IntakeConfigSchema = z.object({
  skipped: z.boolean().optional(),
  sources: z.array(IntakeSourceSchema).optional(),
});

export const IntakeItemSchema = z.object({
  id: z.string(),
  sourceId: z.string(),
  externalId: z.string(),
  kind: z.enum(["requirement", "bug", "request", "log", "other"]),
  title: z.string(),
  body: z.string(),
  url: z.string().nullable(),
  sourcePath: z.string().nullable(),
  triage: z.enum(["new", "accepted", "merged", "rejected"]),
  mergedIntoId: z.string().nullable(),
  goal: z.string().nullable(),
  resultUrl: z.string().nullable(),
});

export type IntakeSourceConfig = z.infer<typeof IntakeSourceSchema>;
export type IntakeItem = z.infer<typeof IntakeItemSchema>;
export type IntakeKind = IntakeItem["kind"];

export interface IntakeDraft {
  externalId: string;
  kind: IntakeKind;
  title: string;
  body: string;
  url: string | null;
  sourcePath: string | null;
}

export interface SourceHealth {
  id: string;
  label: string;
  adapter: string;
  state: "healthy" | "empty" | "error" | "later";
  detail: string;
}

export interface LaterSource {
  id: string;
  label: string;
  detail: string;
}

export interface IntakeSnapshot {
  skipped: boolean;
  credentialStore: "encrypted" | "file";
  items: IntakeItem[];
  sources: SourceHealth[];
  later: LaterSource[];
}

export interface CommandResult {
  status: number;
  stdout: string;
  stderr: string;
}

export type CommandRunner = (command: string, args: readonly string[]) => Promise<CommandResult>;

export interface SecretStore {
  get(account: string): Promise<string | null>;
  set(account: string, secret: string): Promise<void>;
}

/**
 * These tools are named so the connect step can say they are not fetching.
 * A pull that returned nothing would look like a healthy empty inbox.
 */
export const LATER_SOURCES: readonly LaterSource[] = [
  {
    id: "jira",
    label: "Jira",
    detail: "A site and an issue key can feed bugs. Not fetching yet.",
  },
  {
    id: "notion",
    label: "Notion",
    detail: "A database of specs can feed requirements. Not fetching yet.",
  },
  {
    id: "gmail",
    label: "Gmail",
    detail: "A support inbox can feed requests. Not fetching yet.",
  },
  {
    id: "drive",
    label: "Google Drive",
    detail: "A folder of briefs can feed requirements. Not fetching yet.",
  },
  {
    id: "granola",
    label: "Granola",
    detail: "Meeting notes can feed requests. Not fetching yet.",
  },
  {
    id: "sentry",
    label: "Sentry",
    detail: "Unresolved issues can feed bugs. Not fetching yet.",
  },
];

export function intakeItemId(sourceId: string, externalId: string): string {
  const digest = createHash("sha256")
    .update(`${sourceId}\0${externalId}`)
    .digest("hex")
    .slice(0, 16);
  return `in_${digest}`;
}

export function intakeGoal(
  item: Pick<IntakeItem, "id" | "title" | "body" | "url" | "sourcePath">,
): string {
  const where = item.url ?? item.sourcePath;
  const link = where ? `\n\nSource: ${where}` : "";
  return `${item.title}\n\n${item.body.trim()}${link}\n\nIntake-Id: ${item.id}`.trim();
}
