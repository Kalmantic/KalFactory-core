import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { INTAKE_ADAPTERS } from "./adapters.js";
import {
  LATER_SOURCES,
  intakeGoal,
  intakeItemId,
  type CommandResult,
  type CommandRunner,
  type IntakeItem,
  type IntakeSnapshot,
  type IntakeSourceConfig,
  type SecretStore,
  type SourceHealth,
} from "./model.js";
import {
  readIntakeConfig,
  readIntakeQueue,
  sourceLooksValid,
  writeIntakeConfig,
  writeIntakeQueue,
} from "./store.js";

const execFileAsync = promisify(execFile);

export interface IntakeDeps {
  run: CommandRunner;
  secrets: SecretStore;
  credentialStore: "encrypted" | "file";
}

export interface TriageInput {
  itemId: string;
  action: "accept" | "reject" | "merge";
  mergeIntoId?: string | null;
}

export interface ResultInput {
  itemId: string;
  resultUrl: string;
}

async function defaultRun(command: string, args: readonly string[]): Promise<CommandResult> {
  try {
    const result = await execFileAsync(command, [...args], { encoding: "utf8" });
    return { status: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    return commandFailure(error);
  }
}

function commandFailure(error: unknown): CommandResult {
  if (typeof error !== "object" || error === null) throw error;
  const status = "status" in error && typeof error.status === "number" ? error.status : 1;
  const stdout = "stdout" in error && typeof error.stdout === "string" ? error.stdout : "";
  const stderr = "stderr" in error && typeof error.stderr === "string" ? error.stderr : "";
  return { status, stdout, stderr };
}

function keptDecision(
  saved: IntakeItem | undefined,
): Pick<IntakeItem, "triage" | "mergedIntoId" | "goal" | "resultUrl"> {
  return {
    triage: saved?.triage ?? "new",
    mergedIntoId: saved?.mergedIntoId ?? null,
    goal: saved?.goal ?? null,
    resultUrl: saved?.resultUrl ?? null,
  };
}

async function readSource(
  source: IntakeSourceConfig,
  deps: IntakeDeps,
  prior: Map<string, IntakeItem>,
): Promise<{ health: SourceHealth; items: IntakeItem[] }> {
  if (!sourceLooksValid(source)) {
    return {
      health: {
        id: source.id,
        label: source.label,
        adapter: source.adapter,
        state: "error",
        detail: "This source is missing a path or an owner/repo.",
      },
      items: [],
    };
  }
  const drafts = await INTAKE_ADAPTERS[source.adapter].pull(source, {
    secrets: deps.secrets,
    run: deps.run,
  });
  const items = drafts.map((draft) => ({
    ...draft,
    id: intakeItemId(source.id, draft.externalId),
    sourceId: source.id,
    ...keptDecision(prior.get(intakeItemId(source.id, draft.externalId))),
  }));
  const detail = drafts.length === 0 ? "Nothing new" : `${drafts.length} ready`;
  return {
    health: {
      id: source.id,
      label: source.label,
      adapter: source.adapter,
      state: drafts.length === 0 ? "empty" : "healthy",
      detail,
    },
    items,
  };
}

export async function refreshIntake(home: string, deps: IntakeDeps): Promise<IntakeSnapshot> {
  const config = readIntakeConfig(home);
  const previous = readIntakeQueue(home);
  const prior = new Map(previous.map((item) => [item.id, item]));
  const items: IntakeItem[] = [];
  const sources: SourceHealth[] = [];
  for (const source of config.sources) {
    try {
      const read = await readSource(source, deps, prior);
      sources.push(read.health);
      items.push(...read.items);
    } catch (error) {
      sources.push({
        id: source.id,
        label: source.label,
        adapter: source.adapter,
        state: "error",
        detail: error instanceof Error ? error.message : "This source could not be read.",
      });
    }
  }
  for (const saved of previous) {
    const stillThere = items.some((item) => item.id === saved.id);
    if (saved.triage !== "new" && !stillThere) items.push(saved);
  }
  writeIntakeQueue(home, items);
  return {
    skipped: config.skipped,
    credentialStore: deps.credentialStore,
    items,
    sources,
    later: [...LATER_SOURCES],
  };
}

export function skipIntake(home: string): void {
  const config = readIntakeConfig(home);
  writeIntakeConfig(home, { ...config, skipped: true });
}

export async function saveIntakeSources(
  home: string,
  sources: IntakeSourceConfig[],
  tokens: Readonly<Record<string, string>>,
  deps: IntakeDeps,
): Promise<IntakeSnapshot> {
  for (const [account, secret] of Object.entries(tokens)) {
    if (secret.trim()) await deps.secrets.set(account, secret.trim());
  }
  writeIntakeConfig(home, { skipped: false, sources });
  return refreshIntake(home, deps);
}

function mergeTarget(
  items: IntakeItem[],
  item: IntakeItem,
  mergeIntoId: string | null | undefined,
): IntakeItem | undefined {
  if (mergeIntoId) {
    return items.find((entry) => entry.id === mergeIntoId && entry.triage === "accepted");
  }
  return items.find((entry) => entry.triage === "accepted" && entry.id !== item.id);
}

export function triageIntake(home: string, input: TriageInput): IntakeItem {
  const items = readIntakeQueue(home);
  const item = items.find((entry) => entry.id === input.itemId);
  if (!item) throw new Error("That item is no longer in the queue.");
  if (input.action === "accept") {
    item.triage = "accepted";
    item.goal = intakeGoal(item);
  } else if (input.action === "reject") {
    item.triage = "rejected";
  } else {
    const target = mergeTarget(items, item, input.mergeIntoId);
    if (!target) throw new Error("Accept one item before merging another into it.");
    item.triage = "merged";
    item.mergedIntoId = target.id;
  }
  writeIntakeQueue(home, items);
  return item;
}

export async function recordIntakeResult(
  home: string,
  input: ResultInput,
  deps: IntakeDeps,
): Promise<void> {
  const items = readIntakeQueue(home);
  const item = items.find((entry) => entry.id === input.itemId);
  if (!item) throw new Error("That item is no longer in the queue.");
  if (item.resultUrl === input.resultUrl) return;
  const source = readIntakeConfig(home).sources.find((entry) => entry.id === item.sourceId);
  const adapter = source ? INTAKE_ADAPTERS[source.adapter] : undefined;
  if (source && adapter?.linkResult) {
    await adapter.linkResult(item, source, input.resultUrl, {
      secrets: deps.secrets,
      run: deps.run,
    });
  }
  item.resultUrl = input.resultUrl;
  writeIntakeQueue(home, items);
}

export function intakeDeps(
  secrets: SecretStore,
  credentialStore: IntakeDeps["credentialStore"],
): IntakeDeps {
  return { run: defaultRun, secrets, credentialStore };
}
