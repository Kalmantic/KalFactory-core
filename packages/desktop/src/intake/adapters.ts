import {
  appendFileSync,
  closeSync,
  fstatSync,
  openSync,
  readFileSync,
  readdirSync,
  readSync,
  statSync,
} from "node:fs";
import path from "node:path";

import { linkLinearResult, pullLinear } from "./linear.js";
import type {
  CommandRunner,
  IntakeDraft,
  IntakeItem,
  IntakeKind,
  IntakeSourceConfig,
  SecretStore,
} from "./model.js";

const MARKDOWN_LIMIT = 64;
const LOG_BYTES = 64 * 1024;

export interface AdapterContext {
  secrets: SecretStore;
  run: CommandRunner;
}

/**
 * One source type. `pull` reads new work. `linkResult` writes the factory's
 * pull request back when that source has a place to put it.
 */
export interface IntakeAdapter {
  id: IntakeSourceConfig["adapter"];
  pull(source: IntakeSourceConfig, ctx: AdapterContext): Promise<IntakeDraft[]>;
  linkResult?(
    item: IntakeItem,
    source: IntakeSourceConfig,
    resultUrl: string,
    ctx: AdapterContext,
  ): Promise<void>;
}

function kindFromName(name: string): IntakeKind {
  const lower = name.toLowerCase();
  if (lower.startsWith("bug")) return "bug";
  if (lower.startsWith("request") || lower.startsWith("customer")) return "request";
  if (lower.startsWith("log")) return "log";
  if (lower.startsWith("spec") || lower.startsWith("requirement")) return "requirement";
  return "other";
}

function titleFromMarkdown(fileName: string, body: string): string {
  const heading = body.match(/^#\s+(.+)$/m)?.[1]?.trim();
  if (heading && heading.length > 0) return heading;
  return fileName.replace(/\.md$/i, "");
}

function insideRoot(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return relative.length > 0 && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function pullFolder(source: IntakeSourceConfig): IntakeDraft[] {
  const root = source.path ? path.resolve(source.path) : "";
  if (!root) return [];
  const files: string[] = [];
  collectMarkdown(root, root, 0, files);
  return files.map((file) => {
    const body = readFileSync(file, "utf8").slice(0, 20_000);
    const name = path.basename(file);
    return {
      externalId: path.relative(root, file),
      kind: kindFromName(name),
      title: titleFromMarkdown(name, body),
      body,
      url: null,
      sourcePath: file,
    };
  });
}

function collectMarkdown(root: string, dir: string, depth: number, files: string[]): void {
  if (depth > 2 || files.length >= MARKDOWN_LIMIT) return;
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const file = path.join(dir, name);
    if (statSync(file).isDirectory()) {
      collectMarkdown(root, file, depth + 1, files);
    } else if (name.endsWith(".md") && insideRoot(root, file)) {
      files.push(file);
    }
    if (files.length >= MARKDOWN_LIMIT) return;
  }
}

function readTail(file: string): { text: string; mtimeMs: number } {
  const fd = openSync(file, "r");
  try {
    const info = fstatSync(fd);
    const length = Math.min(info.size, LOG_BYTES);
    const buffer = Buffer.alloc(length);
    if (length > 0) readSync(fd, buffer, 0, length, info.size - length);
    return { text: buffer.toString("utf8"), mtimeMs: info.mtimeMs };
  } finally {
    closeSync(fd);
  }
}

function pullLogs(source: IntakeSourceConfig): IntakeDraft[] {
  const root = source.path ? path.resolve(source.path) : "";
  if (!root) return [];
  const drafts: IntakeDraft[] = [];
  for (const name of readdirSync(root)) {
    if (!name.endsWith(".log")) continue;
    const file = path.join(root, name);
    if (!statSync(file).isFile() || !insideRoot(root, file)) continue;
    const tail = readTail(file);
    const lines = tail.text
      .split(/\r?\n/)
      .filter((line) => /error|exception|fatal|fail/i.test(line));
    if (lines.length === 0) continue;
    drafts.push({
      externalId: `${path.relative(root, file)}:${tail.mtimeMs}`,
      kind: "log",
      title: `Errors in ${name}`,
      body: lines.slice(-20).join("\n"),
      url: null,
      sourcePath: file,
    });
  }
  return drafts;
}

interface GitHubIssue {
  number: number;
  title: string;
  body: string;
  url: string;
}

function githubIssue(value: unknown): GitHubIssue | null {
  if (typeof value !== "object" || value === null) return null;
  if ("pull_request" in value && value.pull_request) return null;
  if (!("number" in value) || typeof value.number !== "number") return null;
  if (!("title" in value) || typeof value.title !== "string") return null;
  if (!("url" in value) || typeof value.url !== "string") return null;
  const body = "body" in value && typeof value.body === "string" ? value.body : "";
  return { number: value.number, title: value.title, body, url: value.url };
}

function issueDraft(issue: GitHubIssue): IntakeDraft {
  return {
    externalId: String(issue.number),
    kind: "bug",
    title: issue.title,
    body: issue.body,
    url: issue.url,
    sourcePath: null,
  };
}

function issuesFromPayload(payload: unknown): IntakeDraft[] {
  if (!Array.isArray(payload)) return [];
  const drafts: IntakeDraft[] = [];
  for (const entry of payload) {
    const issue = githubIssue(entry);
    if (issue) drafts.push(issueDraft(issue));
  }
  return drafts;
}

async function pullGitHub(source: IntakeSourceConfig, ctx: AdapterContext): Promise<IntakeDraft[]> {
  const repo = source.repo ?? "";
  const token = await ctx.secrets.get(source.id);
  if (token) return pullGitHubApi(repo, token);
  const result = await ctx.run("gh", [
    "issue",
    "list",
    "--repo",
    repo,
    "--state",
    "open",
    "--limit",
    "20",
    "--json",
    "number,title,body,url",
  ]);
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || `gh could not list issues for ${repo}`);
  }
  let payload: unknown;
  try {
    payload = JSON.parse(result.stdout);
  } catch {
    throw new Error(`gh returned unreadable issues for ${repo}`);
  }
  return issuesFromPayload(payload);
}

async function pullGitHubApi(repo: string, token: string): Promise<IntakeDraft[]> {
  const response = await fetch(
    `https://api.github.com/repos/${repo}/issues?state=open&per_page=20`,
    {
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" },
    },
  );
  if (!response.ok) throw new Error(`GitHub returned ${response.status} for ${repo}`);
  return issuesFromPayload(await response.json());
}

function linkFolder(item: IntakeItem, resultUrl: string): void {
  if (!item.sourcePath) return;
  const marker = `Factory result: ${resultUrl}`;
  const current = readFileSync(item.sourcePath, "utf8");
  if (current.includes(marker)) return;
  appendFileSync(item.sourcePath, `\n\n${marker}\n`);
}

async function linkGitHub(
  item: IntakeItem,
  source: IntakeSourceConfig,
  resultUrl: string,
  ctx: AdapterContext,
): Promise<void> {
  if (!source.repo) return;
  const result = await ctx.run("gh", [
    "issue",
    "comment",
    item.externalId,
    "--repo",
    source.repo,
    "--body",
    `Factory result: ${resultUrl}`,
  ]);
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || "Could not comment on the GitHub issue");
  }
}

export const folderAdapter: IntakeAdapter = {
  id: "folder",
  async pull(source) {
    return pullFolder(source);
  },
  async linkResult(item, _source, resultUrl) {
    linkFolder(item, resultUrl);
  },
};

export const logsAdapter: IntakeAdapter = {
  id: "logs",
  async pull(source) {
    return pullLogs(source);
  },
};

export const githubAdapter: IntakeAdapter = {
  id: "github",
  pull: pullGitHub,
  linkResult: linkGitHub,
};

export const linearAdapter: IntakeAdapter = {
  id: "linear",
  pull: pullLinear,
  async linkResult(item, source, resultUrl, ctx) {
    await linkLinearResult(item.externalId, source, resultUrl, ctx);
  },
};

export const INTAKE_ADAPTERS: Record<IntakeSourceConfig["adapter"], IntakeAdapter> = {
  folder: folderAdapter,
  logs: logsAdapter,
  github: githubAdapter,
  linear: linearAdapter,
};
