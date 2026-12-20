import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { runDir } from "./paths.js";
import type { RunRecord } from "./types.js";

export interface WorkerLink {
  frontUrl: string;
  token: string;
}

let link: WorkerLink | null = null;
const sent = new Map<string, string>();

export function setWorkerLink(next: WorkerLink | null): void {
  link = next;
  sent.clear();
}

async function post(pathname: string, body: unknown): Promise<void> {
  if (!link) return;
  const response = await fetch(`${link.frontUrl.replace(/\/$/, "")}${pathname}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${link.token}`,
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error("The front did not accept the worker update.");
}

/** Push the run snapshot the CEO screen reads. */
export async function publishRun(run: RunRecord): Promise<void> {
  await post("/api/worker/update", { run });
}

function walk(dir: string, prefix: string, files: string[]): void {
  for (const name of readdirSync(dir)) {
    // Chrome writes and deletes profile files while the crawl is open.
    if (name === "chrome-profile" || name === "project") continue;
    const full = path.join(dir, name);
    const relative = prefix ? `${prefix}/${name}` : name;
    try {
      if (statSync(full).isDirectory()) walk(full, relative, files);
      else files.push(relative);
    } catch {
      // The file disappeared between listing and reading. The next publish retries.
    }
  }
}

function keepFile(name: string): boolean {
  if (name === "run.json") return false;
  if (name.startsWith("chrome-profile/") || name.startsWith("project/")) return false;
  return true;
}

/** Push screenshots, assets, and the static preview. Skip files already sent. */
export async function publishFiles(runId: string): Promise<void> {
  if (!link) return;
  const root = runDir(runId);
  const files: string[] = [];
  walk(root, "", files);
  for (const name of files) {
    if (!keepFile(name)) continue;
    const full = path.join(root, name);
    const stamp = `${statSync(full).mtimeMs}:${statSync(full).size}`;
    const key = `${runId}:${name}`;
    if (sent.get(key) === stamp) continue;
    const body = readFileSync(full).toString("base64");
    await post("/api/worker/blob", { runId, name, body });
    sent.set(key, stamp);
  }
}
