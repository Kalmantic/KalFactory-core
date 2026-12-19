import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { studioStatePath } from "./paths.js";

function prefsPath(): string {
  return path.join(path.dirname(studioStatePath()), "prefs.json");
}

export function readLoginItem(): boolean {
  if (!existsSync(prefsPath())) return false;
  const parsed: unknown = JSON.parse(readFileSync(prefsPath(), "utf8"));
  return Boolean(
    parsed && typeof parsed === "object" && "openAtLogin" in parsed && parsed.openAtLogin,
  );
}

export function writeLoginItem(enabled: boolean): void {
  mkdirSync(path.dirname(prefsPath()), { recursive: true });
  writeFileSync(prefsPath(), `${JSON.stringify({ openAtLogin: enabled }, null, 2)}\n`);
}
