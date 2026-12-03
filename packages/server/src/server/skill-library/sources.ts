import { spawn } from "node:child_process";
import { mkdir, readdir, realpath, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { SkillImportSource, SkillSourceInfo } from "@openkals/protocol/messages";
import { parseSkillFrontMatter } from "./front-matter.js";
import { SKILL_LIMITS, SkillLibraryError } from "./limits.js";
import { extractZip, isZipArchive } from "./zip.js";

export interface FetchedSkillSource {
  /** Folder that holds SKILL.md. */
  root: string;
  info: SkillSourceInfo;
}

const GIT_TIMEOUT_MS = 120_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;
const REF_PATTERN = /^[A-Za-z0-9._/-]{1,200}$/;

/** `a/b/../c` style subpaths are refused; the result never starts with `/` or `..`. */
export function normalizeSubpath(value: string | undefined): string | undefined {
  const trimmed = value?.trim().replace(/^\/+|\/+$/g, "");
  if (!trimmed) return undefined;
  if (trimmed.includes("\\") || trimmed.includes("\0")) {
    throw new SkillLibraryError("invalid_path", "The subpath has characters that are not allowed.");
  }
  const segments = trimmed.split("/").filter(Boolean);
  if (segments.some((segment) => segment === ".." || segment === ".")) {
    throw new SkillLibraryError("path_traversal", "The subpath must stay inside the repository.");
  }
  return segments.join("/");
}

interface GitTarget {
  url: string;
  ref?: string;
  subpath?: string;
}

/**
 * Accepts https and ssh remotes only, so transports such as `ext::` or `file://` that can run
 * local commands are never reached. A GitHub `/tree/<ref>/<path>` link fills ref and subpath.
 */
export function parseGitTarget(source: Extract<SkillImportSource, { kind: "git" }>): GitTarget {
  const raw = source.url.trim();
  const explicitRef = source.ref?.trim() || undefined;
  const explicitSubpath = normalizeSubpath(source.subpath);
  if (/^git@[A-Za-z0-9.-]+:[A-Za-z0-9._~/-]+$/.test(raw)) {
    return { url: raw, ref: explicitRef, subpath: explicitSubpath };
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SkillLibraryError("invalid_url", "Enter an https:// or git@ repository URL.");
  }
  if (url.protocol !== "https:" && url.protocol !== "ssh:") {
    throw new SkillLibraryError(
      "invalid_url",
      "Only https:// and ssh repository URLs are supported.",
    );
  }
  if (url.password || (url.protocol === "https:" && url.username)) {
    throw new SkillLibraryError(
      "invalid_url",
      "Remove credentials from the URL. The host's git sign-in is used instead.",
    );
  }
  let ref = explicitRef;
  let subpath = explicitSubpath;
  let cleanUrl = `${url.protocol}//${url.username ? `${url.username}@` : ""}${url.host}${url.pathname}`;
  const tree = /^\/([^/]+)\/([^/]+)\/tree\/([^/]+)(?:\/(.*))?$/.exec(url.pathname);
  if (url.host === "github.com" && tree) {
    cleanUrl = `https://github.com/${tree[1]}/${tree[2]}`;
    ref = ref ?? tree[3];
    subpath = subpath ?? normalizeSubpath(tree[4]);
  }
  if (ref && (!REF_PATTERN.test(ref) || ref.startsWith("-") || ref.includes(".."))) {
    throw new SkillLibraryError("invalid_ref", "The ref must be a branch or tag name.");
  }
  return { url: cleanUrl.replace(/\/+$/, ""), ref, subpath };
}

function runGit(args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "git",
      [
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "protocol.allow=never",
        "-c",
        "protocol.https.allow=always",
        "-c",
        "protocol.ssh.allow=always",
        "-c",
        "submodule.recurse=false",
        ...args,
      ],
      {
        cwd,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_LFS_SKIP_SMUDGE: "1" },
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 4000) stderr += chunk.toString("utf8");
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), GIT_TIMEOUT_MS);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new SkillLibraryError("git_failed", `git could not start: ${error.message}`));
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve(stdout.trim());
        return;
      }
      const reason = signal ? "timed out" : stderr.trim().split("\n").at(-1) || `exit ${code}`;
      reject(new SkillLibraryError("git_failed", `git clone failed: ${reason}`));
    });
  });
}

async function fetchGit(
  source: Extract<SkillImportSource, { kind: "git" }>,
  workDir: string,
): Promise<FetchedSkillSource> {
  const target = parseGitTarget(source);
  const repo = path.join(workDir, "repo");
  await runGit(
    [
      "clone",
      "--depth",
      "1",
      "--no-tags",
      "--single-branch",
      ...(target.ref ? ["--branch", target.ref] : []),
      "--",
      target.url,
      repo,
    ],
    workDir,
  );
  const commit = await runGit(["rev-parse", "HEAD"], repo);
  const repoReal = await realpath(repo);
  const root = target.subpath ? path.join(repoReal, ...target.subpath.split("/")) : repoReal;
  let rootReal: string;
  try {
    rootReal = await realpath(root);
  } catch {
    throw new SkillLibraryError(
      "missing_folder",
      `The repository has no folder ${target.subpath}.`,
    );
  }
  if (rootReal !== repoReal && !rootReal.startsWith(`${repoReal}${path.sep}`)) {
    throw new SkillLibraryError("path_traversal", "The subpath leaves the repository.");
  }
  return {
    root: rootReal,
    info: {
      kind: "git",
      url: target.url,
      ...(target.ref ? { ref: target.ref } : {}),
      ...(target.subpath ? { subpath: target.subpath } : {}),
      ...(/^[0-9a-f]{40,64}$/.test(commit) ? { commit } : {}),
    },
  };
}

/** GitHub `blob` links point at an HTML page; the raw file is what a skill import needs. */
export function downloadUrlFor(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new SkillLibraryError("invalid_url", "Enter an https:// URL to a SKILL.md or a zip.");
  }
  if (url.protocol !== "https:") {
    throw new SkillLibraryError("invalid_url", "Only https:// URLs are supported.");
  }
  if (url.username || url.password) {
    throw new SkillLibraryError("invalid_url", "Remove credentials from the URL.");
  }
  const blob = /^\/([^/]+)\/([^/]+)\/blob\/(.+)$/.exec(url.pathname);
  if (url.host === "github.com" && blob) {
    return new URL(`https://raw.githubusercontent.com/${blob[1]}/${blob[2]}/${blob[3]}`);
  }
  return url;
}

async function download(url: URL): Promise<Buffer> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
  try {
    let response: Response;
    try {
      response = await fetch(url, { redirect: "follow", signal: controller.signal });
    } catch (error) {
      throw new SkillLibraryError(
        "download_failed",
        `Could not download the skill: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (new URL(response.url || url.href).protocol !== "https:") {
      throw new SkillLibraryError("invalid_url", "The download redirected away from https.");
    }
    if (!response.ok || !response.body) {
      throw new SkillLibraryError(
        "download_failed",
        `The download returned HTTP ${response.status}.`,
      );
    }
    const declared = Number(response.headers.get("content-length") ?? "0");
    if (declared > SKILL_LIMITS.maxDownloadBytes) {
      throw new SkillLibraryError("too_large", "The download is larger than a skill can be.");
    }
    const chunks: Buffer[] = [];
    let received = 0;
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > SKILL_LIMITS.maxDownloadBytes) {
        await reader.cancel();
        throw new SkillLibraryError("too_large", "The download is larger than a skill can be.");
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
  } finally {
    clearTimeout(timer);
  }
}

/** The folder that holds SKILL.md: the archive root, or its single top folder. */
async function skillRootIn(directory: string): Promise<string> {
  const entries = await readdir(directory);
  if (entries.includes("SKILL.md")) return directory;
  if (entries.length === 1) {
    const only = path.join(directory, entries[0]!);
    if ((await stat(only)).isDirectory() && (await readdir(only)).includes("SKILL.md")) return only;
  }
  throw new SkillLibraryError("missing_skill_md", "The zip has no SKILL.md at its top.");
}

async function fetchUrl(
  source: Extract<SkillImportSource, { kind: "url" }>,
  workDir: string,
): Promise<FetchedSkillSource> {
  const url = downloadUrlFor(source.url);
  const bytes = await download(url);
  const info: SkillSourceInfo = { kind: "url", url: source.url.trim() };
  if (isZipArchive(bytes)) {
    const unpacked = path.join(workDir, "zip");
    await mkdir(unpacked, { recursive: true });
    await extractZip(bytes, unpacked);
    return { root: await skillRootIn(unpacked), info };
  }
  const text = bytes.toString("utf8");
  if (text.includes("�") || text.includes("\0")) {
    throw new SkillLibraryError(
      "unsupported_download",
      "The URL must point at a SKILL.md text file or a zip.",
    );
  }
  parseSkillFrontMatter(text);
  const folder = path.join(workDir, "file");
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, "SKILL.md"), text, { mode: 0o644 });
  return { root: folder, info };
}

function fetchLocal(source: Extract<SkillImportSource, { kind: "local" }>): FetchedSkillSource {
  const folder = source.path.trim();
  if (!path.isAbsolute(folder)) {
    throw new SkillLibraryError("invalid_path", "Enter an absolute folder path on the host.");
  }
  return { root: path.resolve(folder), info: { kind: "local", path: path.resolve(folder) } };
}

/** Brings a skill source onto disk under `workDir`. Nothing in it is executed. */
export async function fetchSkillSource(
  source: SkillImportSource,
  workDir: string,
): Promise<FetchedSkillSource> {
  switch (source.kind) {
    case "git":
      return fetchGit(source, workDir);
    case "url":
      return fetchUrl(source, workDir);
    case "local":
      return fetchLocal(source);
  }
}

export function importSourceFromInfo(info: SkillSourceInfo): SkillImportSource {
  if (info.kind === "git" && info.url) {
    return {
      kind: "git",
      url: info.url,
      ...(info.ref ? { ref: info.ref } : {}),
      ...(info.subpath ? { subpath: info.subpath } : {}),
    };
  }
  if (info.kind === "url" && info.url) return { kind: "url", url: info.url };
  if (info.kind === "local" && info.path) return { kind: "local", path: info.path };
  throw new SkillLibraryError("no_source", "This skill has no source to update from.");
}
