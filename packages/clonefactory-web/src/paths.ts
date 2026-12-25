import { homedir } from "node:os";
import path from "node:path";

/** Caps, pairing, and stored requests stay under the CloneFactory folder. */
export function cloneFactoryRoot(): string {
  return path.join(homedir(), "KalFactory", "clonefactory");
}

/** The front keeps jobs and private previews here. Clones stay on the worker. */
export function frontRoot(): string {
  return path.join(cloneFactoryRoot(), "front");
}

export function jobsRoot(): string {
  return path.join(frontRoot(), "jobs");
}

export function jobDir(id: string): string {
  return path.join(jobsRoot(), id);
}

export function pairingPath(): string {
  return path.join(frontRoot(), "pairing.json");
}

export function limitsPath(): string {
  return path.join(cloneFactoryRoot(), "limits.json");
}

export function requestsPath(): string {
  return path.join(cloneFactoryRoot(), "requests.json");
}
