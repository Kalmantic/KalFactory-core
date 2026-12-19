import { execFileSync } from "node:child_process";

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], { cwd, encoding: "utf8" }).trim();
}

export function initRepo(cwd: string): void {
  git(cwd, ["init"]);
  git(cwd, ["config", "user.email", "apps@localhost"]);
  git(cwd, ["config", "user.name", "KalFactory R Edition"]);
}

export function commitAll(cwd: string, message: string): string {
  git(cwd, ["add", "."]);
  git(cwd, ["commit", "-m", message, "--allow-empty"]);
  return git(cwd, ["rev-parse", "--short", "HEAD"]);
}

export function revertTo(cwd: string, sha: string): void {
  git(cwd, ["checkout", sha, "--", "."]);
  commitAll(cwd, `Revert to ${sha}`);
}

export interface GitVersion {
  id: string;
  message: string;
  at: number;
}

export function listVersions(cwd: string): GitVersion[] {
  const log = git(cwd, ["log", "--pretty=%h%x09%ct%x09%s"]);
  if (!log) return [];
  const seen = new Set<string>();
  const versions: GitVersion[] = [];
  for (const line of log.split("\n")) {
    const first = line.indexOf("\t");
    const second = line.indexOf("\t", first + 1);
    const message = line.slice(second + 1);
    // A revert writes the same prompt again. Keep the newest copy only.
    if (seen.has(message)) continue;
    seen.add(message);
    versions.push({
      id: line.slice(0, first),
      at: Number(line.slice(first + 1, second)) * 1000,
      message,
    });
  }
  return versions;
}
