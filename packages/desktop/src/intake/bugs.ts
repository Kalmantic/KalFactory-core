import type { IntakeDeps } from "./engine.js";
import { createLinearIssue } from "./linear.js";
import { readIntakeConfig } from "./store.js";

/** Files a verification bug on the first connected Linear team. Returns the issue URL. */
export async function fileConfiguredLinearBug(
  home: string,
  title: string,
  description: string,
  deps: IntakeDeps,
): Promise<string | null> {
  const source = readIntakeConfig(home).sources.find((entry) => entry.adapter === "linear");
  if (!source?.team) return null;
  const token = await deps.secrets.get(source.id);
  if (!token) return null;
  const filed = await createLinearIssue(token, source.team, title, description);
  return filed.url;
}
