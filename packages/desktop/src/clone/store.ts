import { mkdirSync, readFileSync, unlinkSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";

import type { CloneRun } from "./model.js";

function fileFor(root: string): string {
  return path.join(root, "current.json");
}

function isRun(value: unknown): value is CloneRun {
  if (!value || typeof value !== "object") return false;
  if (!("id" in value) || typeof value.id !== "string") return false;
  if (!("url" in value) || typeof value.url !== "string") return false;
  if (!("stage" in value) || typeof value.stage !== "string") return false;
  if (!("pages" in value) || !Array.isArray(value.pages)) return false;
  return true;
}

export function readCloneRun(root: string): CloneRun | null {
  const file = fileFor(root);
  if (!existsSync(file)) return null;
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  return isRun(parsed) ? parsed : null;
}

export function writeCloneRun(root: string, run: CloneRun): void {
  mkdirSync(root, { recursive: true });
  writeFileSync(fileFor(root), `${JSON.stringify(run, null, 2)}\n`);
}

/** Drops the current run so the person can start from a different URL. */
export function clearCloneRun(root: string): void {
  const file = fileFor(root);
  if (existsSync(file)) unlinkSync(file);
}
