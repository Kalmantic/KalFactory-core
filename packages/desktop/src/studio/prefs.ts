import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { studioStatePath } from "./paths.js";

interface Prefs {
  openAtLogin?: boolean;
  defaultAgent?: string;
  cloneFactoryWorker?: boolean;
  cloneFactoryFront?: string;
  cloneFactoryToken?: string;
}

export interface CloneFactoryWorkerPrefs {
  enabled: boolean;
  frontUrl: string;
  token: string;
}

function prefsPath(): string {
  return path.join(path.dirname(studioStatePath()), "prefs.json");
}

function readPrefs(): Prefs {
  if (!existsSync(prefsPath())) return {};
  const parsed: unknown = JSON.parse(readFileSync(prefsPath(), "utf8"));
  if (!parsed || typeof parsed !== "object") return {};
  return parsed as Prefs;
}

function writePrefs(next: Prefs): void {
  mkdirSync(path.dirname(prefsPath()), { recursive: true });
  writeFileSync(prefsPath(), `${JSON.stringify(next, null, 2)}\n`);
}

export function readLoginItem(): boolean {
  return Boolean(readPrefs().openAtLogin);
}

export function writeLoginItem(enabled: boolean): void {
  writePrefs({ ...readPrefs(), openAtLogin: enabled });
}

export function readDefaultAgent(): string | null {
  const value = readPrefs().defaultAgent;
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function writeDefaultAgent(id: string): void {
  writePrefs({ ...readPrefs(), defaultAgent: id });
}

export function readCloneFactoryWorker(): CloneFactoryWorkerPrefs {
  const prefs = readPrefs();
  return {
    enabled: Boolean(prefs.cloneFactoryWorker),
    frontUrl: prefs.cloneFactoryFront?.trim() || "http://127.0.0.1:8787",
    token: prefs.cloneFactoryToken?.trim() || "",
  };
}

export function writeCloneFactoryWorker(next: CloneFactoryWorkerPrefs): void {
  writePrefs({
    ...readPrefs(),
    cloneFactoryWorker: next.enabled,
    cloneFactoryFront: next.frontUrl,
    cloneFactoryToken: next.token,
  });
}
