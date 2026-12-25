import { homedir } from "node:os";
import path from "node:path";

/** Generated apps live here so they stay after the window closes. */
export function appsRoot(): string {
  return path.join(homedir(), "KalFactory", "apps");
}

export function studioStatePath(): string {
  return path.join(homedir(), "KalFactory", "state.json");
}
