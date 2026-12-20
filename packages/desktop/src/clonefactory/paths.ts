import { homedir } from "node:os";
import path from "node:path";

/** All CloneFactory state stays under the user's KalFactory folder. */
export function cloneFactoryRoot(): string {
  return path.join(homedir(), "KalFactory", "clonefactory");
}

export function runsRoot(): string {
  return path.join(cloneFactoryRoot(), "runs");
}

export function runDir(id: string): string {
  return path.join(runsRoot(), id);
}

export function limitsPath(): string {
  return path.join(cloneFactoryRoot(), "limits.json");
}

export function requestsPath(): string {
  return path.join(cloneFactoryRoot(), "requests.json");
}
