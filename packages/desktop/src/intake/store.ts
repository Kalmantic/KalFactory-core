import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  IntakeConfigSchema,
  IntakeItemSchema,
  type IntakeItem,
  type IntakeSourceConfig,
} from "./model.js";
import { z } from "zod";

export interface IntakeConfigFile {
  skipped: boolean;
  sources: IntakeSourceConfig[];
}

function intakeDir(home: string): string {
  return path.join(home, "intake");
}

function readJson(file: string): unknown {
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, "utf8"));
}

function writeJson(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

export function readIntakeConfig(home: string): IntakeConfigFile {
  const parsed = IntakeConfigSchema.safeParse(readJson(path.join(intakeDir(home), "sources.json")));
  if (!parsed.success) return { skipped: false, sources: [] };
  return {
    skipped: parsed.data.skipped ?? false,
    sources: parsed.data.sources ?? [],
  };
}

export function writeIntakeConfig(home: string, config: IntakeConfigFile): void {
  writeJson(path.join(intakeDir(home), "sources.json"), config);
}

export function readIntakeQueue(home: string): IntakeItem[] {
  const parsed = z
    .object({ items: z.array(IntakeItemSchema).optional() })
    .safeParse(readJson(path.join(intakeDir(home), "queue.json")));
  if (!parsed.success) return [];
  return parsed.data.items ?? [];
}

export function writeIntakeQueue(home: string, items: IntakeItem[]): void {
  writeJson(path.join(intakeDir(home), "queue.json"), { items });
}

export function sourceLooksValid(source: IntakeSourceConfig): boolean {
  if (source.adapter === "github") return /^[^/\s]+\/[^/\s]+$/.test(source.repo ?? "");
  if (source.adapter === "linear") return (source.team ?? "").trim().length > 0;
  return typeof source.path === "string" && source.path.trim().length > 0;
}
