import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { runDir, runsRoot } from "./paths.js";
import { publishFiles, publishRun } from "./publish.js";
import type { RunRecord } from "./types.js";

export function writeRun(run: RunRecord): void {
  const dir = runDir(run.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "run.json"), `${JSON.stringify(run, null, 2)}\n`);
  // The front only sees what the worker pushes. A drop retries on the next write.
  void publishRun(run)
    .then(() => publishFiles(run.id))
    .catch(() => undefined);
}

export function readRun(id: string): RunRecord | null {
  const file = path.join(runDir(id), "run.json");
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, "utf8")) as RunRecord;
}

export function findByToken(token: string): RunRecord | null {
  if (!existsSync(runsRoot())) return null;
  for (const id of readdirSync(runsRoot())) {
    const run = readRun(id);
    if (run?.token === token) return run;
  }
  return null;
}

export function writeRunFile(id: string, name: string, body: string | Buffer): string {
  const dir = runDir(id);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, body);
  return file;
}
