import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { jobDir, jobsRoot } from "./paths.js";
import type { RunRecord } from "./types.js";

export function writeRun(run: RunRecord): void {
  const dir = jobDir(run.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "run.json"), `${JSON.stringify(run, null, 2)}\n`);
}

export function readRun(id: string): RunRecord | null {
  const file = path.join(jobDir(id), "run.json");
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, "utf8")) as RunRecord;
}

export function listRuns(): RunRecord[] {
  if (!existsSync(jobsRoot())) return [];
  return readdirSync(jobsRoot()).flatMap((id) => {
    const run = readRun(id);
    return run ? [run] : [];
  });
}

export function findByToken(token: string): RunRecord | null {
  return listRuns().find((run) => run.token === token) ?? null;
}

export function writeJobFile(id: string, name: string, body: string | Buffer): string {
  const dir = jobDir(id);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, body);
  return file;
}

/** Shot and asset names stay inside the job folder. */
export function jobFile(id: string, name: string): string | null {
  if (name.includes("..") || path.isAbsolute(name)) return null;
  const file = path.join(jobDir(id), name);
  return existsSync(file) ? file : null;
}
