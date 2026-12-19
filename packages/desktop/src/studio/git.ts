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
}

export function listVersions(cwd: string): GitVersion[] {
  const log = git(cwd, ["log", "--pretty=%h%x09%s"]);
  if (!log) return [];
  return log.split("\n").map((line) => {
    const split = line.indexOf("\t");
    return { id: line.slice(0, split), message: line.slice(split + 1) };
  });
}
