import { createHash } from "node:crypto";
import { mkdir, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  RecoveryConstraintsSchema,
  RecoveryConstraintBlockSchema,
  recoveryFailureKind,
  type RecoveryAdmission,
  type RecoveryConstraints,
} from "@openkals/plugin/server";
import { withTimeout } from "../../utils/promise-timeout.js";
import { writeJsonFileAtomic } from "../atomic-file.js";
import type { ProviderSnapshotEntry } from "./agent-sdk-types.js";
import {
  planQuotaRecovery,
  checkQuotaRecoveryConstraints,
  recoveryAccount,
  type QuotaRecoveryBlock,
  type QuotaRecoveryInput,
  type RecoveryBinding,
} from "./quota-recovery-policy.js";

export interface QuotaRecoveryWork extends Omit<QuotaRecoveryInput, "providers"> {
  scopeKey: string;
  agentId: string;
  /** Owner admission revision; changes when user intent or the active runtime changes. */
  revision: string;
  /** Stable across automatic continuations, changed by a new user task. */
  taskId: string;
  failureId: string;
  cwd: string;
  retryAt?: number;
}

export type QuotaRecoveryReason =
  | QuotaRecoveryBlock
  | "no_available_model"
  | "state_changed"
  | "continuation_unconfirmed"
  | "switch_limit";
export type QuotaRecoveryResult =
  | { kind: "not_quota" }
  | { kind: "blocked"; reason: QuotaRecoveryReason }
  | { kind: "healed"; agentId: string; binding: RecoveryBinding };

export interface QuotaRecoveryGrant {
  requestId: string;
  goal?: RecoveryConstraints["goal"];
  remaining?: Extract<RecoveryAdmission, { kind: "ready" }>["remaining"];
}

export interface QuotaReplacementRequest {
  work: QuotaRecoveryWork;
  binding: RecoveryBinding;
  signal: AbortSignal;
  /** Call only after proving the old writer stopped; null withholds all new work. */
  admit(): Promise<QuotaRecoveryGrant | null>;
}

export type QuotaReplacementResult =
  | { kind: "started"; agentId: string }
  | { kind: "changed" }
  | { kind: "unconfirmed" };

export interface QuotaRecoveryPorts {
  inspect(scopeKey: string): Promise<QuotaRecoveryWork | null>;
  providers(cwd: string): Promise<ProviderSnapshotEntry[]>;
  /** Hold the owner's lifecycle lane through stop, durable admission and continuation. */
  replace(input: QuotaReplacementRequest): Promise<QuotaReplacementResult>;
}

const BindingSchema = z.object({ provider: z.string(), model: z.string() });
const RecordSchema = z.object({
  scopeKey: z.string(),
  taskId: z.string(),
  failureId: z.string(),
  phase: z.enum(["planning", "stopping", "continuing", "healed", "blocked"]),
  switches: z.number().int().nonnegative(),
  constraints: RecoveryConstraintsSchema.optional(),
  target: BindingSchema.optional(),
  continuedAgentId: z.string().optional(),
  reason: z
    .enum([
      ...RecoveryConstraintBlockSchema.options,
      "paused",
      "canceled",
      "archived",
      "cleanup_unconfirmed",
      "no_available_model",
      "state_changed",
      "continuation_unconfirmed",
      "switch_limit",
      "context_not_recorded",
      "permissions_not_checked",
      "catalog_not_checked",
      "owner_not_checked",
    ])
    .optional(),
});
type RecoveryRecord = z.infer<typeof RecordSchema>;
const BlockSchema = z.object({
  provider: z.string(),
  model: z.string().optional(),
  account: z.string().optional(),
  until: z.number().finite(),
});

/** Daemon-owned store. Recovery clients share the daemon service, not file writers. */
export class FileQuotaRecoveryStore {
  private readonly blockWrites = new Map<string, Promise<void>>();
  constructor(private readonly root: string) {}
  recordPath(scopeKey: string): string {
    return path.join(
      this.root,
      `recovery-${createHash("sha256").update(scopeKey).digest("hex")}.json`,
    );
  }
  async get(scopeKey: string): Promise<RecoveryRecord | null> {
    try {
      const record = RecordSchema.parse(
        JSON.parse(await readFile(this.recordPath(scopeKey), "utf8")),
      );
      if (record.scopeKey !== scopeKey)
        throw new Error("Quota recovery record does not match this work scope");
      return record;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
      throw error;
    }
  }
  async put(record: RecoveryRecord): Promise<void> {
    await writeJsonFileAtomic(this.recordPath(record.scopeKey), RecordSchema.parse(record));
  }
  async block(binding: RecoveryBinding, modelOnly: boolean, until: number): Promise<void> {
    const account = recoveryAccount(binding);
    const block = BlockSchema.parse({
      provider: binding.provider,
      until,
    });
    if (modelOnly) block.model = binding.model;
    else if (account !== binding.provider) block.account = account;
    const key = block.account
      ? JSON.stringify(["account", block.provider, block.account])
      : `${block.provider}\0${block.model ?? ""}`;
    const file = path.join(
      this.root,
      `quota-${createHash("sha256").update(key).digest("hex")}.json`,
    );
    const previous = this.blockWrites.get(file) ?? Promise.resolve();
    const write = previous
      .catch(() => {})
      .then(async () => {
        try {
          const saved = BlockSchema.parse(JSON.parse(await readFile(file, "utf8")));
          block.until = Math.max(saved.until, block.until);
        } catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
        }
        return writeJsonFileAtomic(file, block);
      });
    this.blockWrites.set(file, write);
    try {
      await write;
    } finally {
      if (this.blockWrites.get(file) === write) this.blockWrites.delete(file);
    }
  }
  async exclusions(
    now: number,
  ): Promise<{ providers: string[]; accounts: string[]; bindings: string[] }> {
    await mkdir(this.root, { recursive: true });
    const providers: string[] = [],
      accounts: string[] = [],
      bindings: string[] = [];
    for (const name of await readdir(this.root)) {
      if (!/^quota-[a-f0-9]{64}\.json$/.test(name)) continue;
      const block = BlockSchema.parse(
        JSON.parse(await readFile(path.join(this.root, name), "utf8")),
      );
      if (block.until <= now) continue;
      if (block.model !== undefined) bindings.push(`${block.provider}/${block.model}`);
      else if (block.account !== undefined) accounts.push(block.account);
      else providers.push(block.provider);
    }
    return { providers, accounts, bindings };
  }
}

interface PreparedQuotaRecovery {
  kind: "prepared";
  work: QuotaRecoveryWork;
  record: RecoveryRecord;
  binding: RecoveryBinding;
  providers: ProviderSnapshotEntry[];
}

type CurrentQuotaAdmission =
  | { kind: "ready"; work: QuotaRecoveryWork }
  | Extract<QuotaRecoveryResult, { kind: "blocked" }>;

function retainedConstraintFailure(
  previous: RecoveryConstraints | undefined,
  current: RecoveryConstraints | undefined,
): QuotaRecoveryReason | null {
  if (!previous) return null;
  if (!current) return "budget_not_recorded";
  for (const key of ["tokens", "spendMicros", "attempts"] as const) {
    const before = previous[key],
      after = current[key];
    if (before.kind !== "recorded") continue;
    if (after.kind !== "recorded" || after.used < before.used) return "budget_not_recorded";
    if (after.limit !== before.limit) return "state_changed";
  }
  if (previous.deadline.kind === "recorded") {
    if (current.deadline.kind !== "recorded") return "budget_not_recorded";
    if (current.deadline.at !== previous.deadline.at) return "state_changed";
  }
  if (previous.goal.kind === "recorded") {
    if (current.goal.kind !== "recorded") return "goal_not_recorded";
    if (
      previous.goal.id !== current.goal.id ||
      previous.goal.revision !== current.goal.revision ||
      previous.goal.objective !== current.goal.objective
    )
      return "state_changed";
  }
  return null;
}

function sameQuotaTask(
  current: QuotaRecoveryWork | null,
  expected: QuotaRecoveryWork,
): current is QuotaRecoveryWork {
  return (
    current !== null &&
    current.failureId === expected.failureId &&
    current.taskId === expected.taskId &&
    current.agentId === expected.agentId &&
    current.current.provider === expected.current.provider &&
    current.current.model === expected.current.model
  );
}

function completedRecovery(
  record: RecoveryRecord | null,
  work: QuotaRecoveryWork,
): QuotaRecoveryResult | null {
  if (
    record?.phase !== "healed" ||
    record.taskId !== work.taskId ||
    record.failureId !== work.failureId ||
    !record.target ||
    !record.continuedAgentId
  )
    return null;
  return { kind: "healed", agentId: record.continuedAgentId, binding: record.target };
}

/** Deterministic quota healing shared by every run owner; it spends no model tokens. */
export class QuotaRecovery {
  private readonly inFlight = new Map<
    string,
    { failureId: string; work: Promise<QuotaRecoveryResult> }
  >();
  constructor(
    private readonly store: FileQuotaRecoveryStore,
    private readonly ports: QuotaRecoveryPorts,
    private readonly options: {
      now?: () => number;
      maxSwitches?: number;
      stopTimeoutMs?: number;
      continueTimeoutMs?: number;
      catalogTimeoutMs?: number;
    } = {},
  ) {
    for (const value of [
      options.maxSwitches,
      options.stopTimeoutMs,
      options.continueTimeoutMs,
      options.catalogTimeoutMs,
    ]) {
      if (value !== undefined && (!Number.isSafeInteger(value) || value < 1))
        throw new Error("Quota recovery limits must be positive safe integers");
    }
  }

  recover(scopeKey: string, failureId: string): Promise<QuotaRecoveryResult> {
    const active = this.inFlight.get(scopeKey);
    if (active)
      return active.failureId === failureId
        ? active.work
        : active.work.then(() => this.recover(scopeKey, failureId));
    const work = this.run(scopeKey, failureId);
    const pending = { failureId, work };
    this.inFlight.set(scopeKey, pending);
    void work
      .finally(() => {
        if (this.inFlight.get(scopeKey) === pending) this.inFlight.delete(scopeKey);
      })
      .catch(() => {});
    return work;
  }

  private async run(scopeKey: string, failureId: string): Promise<QuotaRecoveryResult> {
    const source = await this.ports.inspect(scopeKey);
    if (!source || source.failureId !== failureId)
      return { kind: "blocked", reason: "state_changed" };
    const work = structuredClone(source);
    if (work.constraints) work.constraints = RecoveryConstraintsSchema.parse(work.constraints);
    if (recoveryFailureKind(work.failure) !== "quota") return { kind: "not_quota" };
    await this.coolAccount(work);
    if (work.blocked) return { kind: "blocked", reason: work.blocked };
    const initial = planQuotaRecovery({ ...work, providers: [] }, (this.options.now ?? Date.now)());
    if (initial.kind === "blocked" && initial.reason !== "no_available_model") return initial;
    const previous = await this.store.get(scopeKey);
    if (previous?.phase === "continuing")
      return { kind: "blocked", reason: "continuation_unconfirmed" };
    const completed = completedRecovery(previous, work);
    if (completed) return completed;
    if (previous?.taskId === work.taskId) {
      const retained = retainedConstraintFailure(previous.constraints, work.constraints);
      if (retained) return { kind: "blocked", reason: retained };
    }
    const switches = previous?.taskId === work.taskId ? previous.switches : 0;
    if (switches >= (this.options.maxSwitches ?? 5))
      return { kind: "blocked", reason: "switch_limit" };
    const prepared = await this.prepare(work, switches);
    return prepared.kind === "prepared" ? this.execute(prepared) : prepared;
  }

  private async coolAccount(work: QuotaRecoveryWork): Promise<void> {
    const now = (this.options.now ?? Date.now)();
    const until =
      work.retryAt !== undefined && work.retryAt > now ? work.retryAt : now + 15 * 60_000;
    await this.store.block(work.current, work.quotaScope === "model", until);
  }

  private async blocked(
    record: RecoveryRecord,
    reason: QuotaRecoveryReason,
  ): Promise<QuotaRecoveryResult> {
    await this.store.put({ ...record, phase: "blocked", reason });
    return { kind: "blocked", reason };
  }

  private async prepare(
    work: QuotaRecoveryWork,
    switches: number,
  ): Promise<PreparedQuotaRecovery | QuotaRecoveryResult> {
    const record: RecoveryRecord = {
      scopeKey: work.scopeKey,
      taskId: work.taskId,
      failureId: work.failureId,
      phase: "planning",
      switches,
      ...(work.constraints ? { constraints: work.constraints } : {}),
    };
    await this.store.put(record);
    let providers: ProviderSnapshotEntry[];
    try {
      providers = await withTimeout({
        promise: this.ports.providers(work.cwd),
        timeoutMs: this.options.catalogTimeoutMs ?? 15_000,
        label: "quota replacement catalog",
      });
    } catch {
      return this.blocked(record, "catalog_not_checked");
    }
    const exclusions = await this.store.exclusions((this.options.now ?? Date.now)());
    const latest = await this.ports.inspect(work.scopeKey);
    if (
      !sameQuotaTask(latest, work) ||
      latest.revision !== work.revision ||
      !this.sameConstraints(latest, work)
    )
      return this.blocked(record, "state_changed");
    const plan = planQuotaRecovery(
      {
        ...latest,
        providers,
        excludedProviders: [...exclusions.providers, ...(latest.excludedProviders ?? [])],
        excludedAccounts: [...exclusions.accounts, ...(latest.excludedAccounts ?? [])],
        excludedBindings: [...exclusions.bindings, ...(latest.excludedBindings ?? [])],
      },
      (this.options.now ?? Date.now)(),
    );
    if (plan.kind === "blocked") return this.blocked(record, plan.reason);
    if (plan.kind === "not_quota") return plan;
    return {
      kind: "prepared",
      // Owners may mutate or replace their live state while shutdown awaits.
      // Admission must compare against the selected intent, not that same live object.
      work: structuredClone(latest),
      binding: plan.binding,
      providers,
      record: { ...record, phase: "stopping", target: plan.binding },
    };
  }

  private async uncertain(record: RecoveryRecord): Promise<QuotaRecoveryResult> {
    await this.store.put({ ...record, phase: "continuing", reason: "continuation_unconfirmed" });
    return { kind: "blocked", reason: "continuation_unconfirmed" };
  }

  private async execute(prepared: PreparedQuotaRecovery): Promise<QuotaRecoveryResult> {
    const { work, record, binding, providers } = prepared;
    await this.store.put(record);
    const beforeStop = await this.inspectAdmission(work, binding, providers);
    if (beforeStop.kind === "blocked") return this.blocked(record, beforeStop.reason);
    const charged = record.constraints && structuredClone(record.constraints);
    if (charged?.attempts.kind === "recorded") charged.attempts.used++;
    const admitted = {
      ...record,
      phase: "continuing" as const,
      switches: record.switches + 1,
      ...(charged ? { constraints: charged } : {}),
    };
    const abort = new AbortController();
    let active = true;
    let admissionAttempted = false;
    let granted = false;
    let admissionFailure: QuotaRecoveryReason | null = null;
    let admission: Promise<QuotaRecoveryGrant | null> | undefined;
    let expire: () => void = () => {};
    const expired = new Promise<never>((_resolve, reject) => {
      expire = () => {
        active = false;
        abort.abort();
        reject(new Error("Quota replacement deadline exceeded"));
      };
    });
    const waitMs = (limit: number) =>
      work.constraints?.deadline.kind === "recorded"
        ? Math.max(
            1,
            Math.min(limit, work.constraints.deadline.at - (this.options.now ?? Date.now)()),
          )
        : limit;
    let timer = setTimeout(expire, waitMs(this.options.stopTimeoutMs ?? 30_000));
    const admit = () => {
      admission ??= (async () => {
        if (!active) return null;
        const latest = await this.inspectAdmission(work, binding, providers);
        if (!active) return null;
        if (latest.kind === "blocked") {
          admissionFailure = latest.reason;
          return null;
        }
        const settledConstraints =
          latest.work.constraints && structuredClone(latest.work.constraints);
        if (settledConstraints) {
          admitted.constraints = structuredClone(settledConstraints);
          if (admitted.constraints.attempts.kind === "recorded")
            admitted.constraints.attempts.used++;
        }
        // Persist intent before authorizing native creation. A lost acknowledgement is never replayed.
        admissionAttempted = true;
        await this.store.put(admitted);
        if (!active) return null;
        const confirmed = await this.inspectAdmission(work, binding, providers);
        if (!active) return null;
        if (confirmed.kind === "blocked") {
          admissionFailure = confirmed.reason;
          return null;
        }
        if (JSON.stringify(settledConstraints) !== JSON.stringify(confirmed.work.constraints))
          return null;
        const checked = checkQuotaRecoveryConstraints(
          confirmed.work,
          binding,
          (this.options.now ?? Date.now)(),
        );
        if (checked?.kind === "blocked") {
          admissionFailure = checked.reason;
          return null;
        }
        clearTimeout(timer);
        timer = setTimeout(expire, waitMs(this.options.continueTimeoutMs ?? 30_000));
        granted = true;
        return {
          requestId: `quota-recovery-${createHash("sha256").update(`${work.scopeKey}\0${work.failureId}`).digest("hex")}`,
          ...(checked?.kind === "ready"
            ? {
                goal: confirmed.work.constraints!.goal,
                remaining: {
                  ...checked.remaining,
                  attempts:
                    checked.remaining.attempts === null ? null : checked.remaining.attempts - 1,
                },
              }
            : {}),
        };
      })();
      return admission;
    };
    try {
      const continued = await Promise.race([
        this.ports.replace({ work, binding, signal: abort.signal, admit }),
        expired,
      ]);
      if (continued.kind === "unconfirmed")
        return admissionAttempted
          ? this.uncertain(admitted)
          : this.blocked(record, "cleanup_unconfirmed");
      if (continued.kind === "changed" || !granted)
        return this.blocked(
          admissionAttempted ? admitted : record,
          this.expiredBudget(work, binding) ?? admissionFailure ?? "state_changed",
        );
      await this.store.put({ ...admitted, phase: "healed", continuedAgentId: continued.agentId });
      return { kind: "healed", agentId: continued.agentId, binding };
    } catch {
      return admissionAttempted
        ? this.uncertain(admitted)
        : this.blocked(record, "cleanup_unconfirmed");
    } finally {
      active = false;
      abort.abort();
      clearTimeout(timer);
    }
  }

  private expiredBudget(
    work: QuotaRecoveryWork,
    binding: RecoveryBinding,
  ): QuotaRecoveryReason | null {
    const checked = checkQuotaRecoveryConstraints(work, binding, (this.options.now ?? Date.now)());
    return checked?.kind === "blocked" ? checked.reason : null;
  }

  private async inspectAdmission(
    work: QuotaRecoveryWork,
    binding: RecoveryBinding,
    providers: ProviderSnapshotEntry[],
  ): Promise<CurrentQuotaAdmission> {
    // Another conversation can exhaust this account while catalog/shutdown/persistence awaits.
    const exclusions = await this.store.exclusions((this.options.now ?? Date.now)());
    const latest = await this.ports.inspect(work.scopeKey);
    if (
      !sameQuotaTask(latest, work) ||
      latest.revision !== work.revision ||
      !this.sameConstraints(latest, work)
    )
      return { kind: "blocked", reason: "state_changed" };
    if (latest.blocked) return { kind: "blocked", reason: latest.blocked };
    const key = `${binding.provider}/${binding.model}`;
    if (latest.allowedBindings && !latest.allowedBindings.includes(key))
      return { kind: "blocked", reason: "state_changed" };
    const plan = planQuotaRecovery(
      {
        ...latest,
        providers,
        allowedBindings: [key],
        excludedProviders: [...exclusions.providers, ...(latest.excludedProviders ?? [])],
        excludedAccounts: [...exclusions.accounts, ...(latest.excludedAccounts ?? [])],
        excludedBindings: [...exclusions.bindings, ...(latest.excludedBindings ?? [])],
      },
      (this.options.now ?? Date.now)(),
    );
    if (plan.kind === "blocked") return plan;
    if (plan.kind === "not_quota") return { kind: "blocked", reason: "state_changed" };
    return { kind: "ready", work: latest };
  }

  private sameConstraints(current: QuotaRecoveryWork, expected: QuotaRecoveryWork): boolean {
    if (!current.constraints) return !expected.constraints;
    const parsed = RecoveryConstraintsSchema.safeParse(current.constraints);
    if (!parsed.success) return false;
    const constraints = parsed.data;
    for (const key of ["tokens", "spendMicros", "attempts"] as const) {
      const before = expected.constraints?.[key],
        after = constraints[key];
      if (before?.kind === "recorded" && after.kind === "recorded" && after.used >= before.used)
        after.used = before.used;
    }
    return JSON.stringify(constraints) === JSON.stringify(expected.constraints);
  }
}
