import type { AgentModelDefinition, ProviderSnapshotEntry } from "./agent-sdk-types.js";
import {
  hasRecoveryModelAccess,
  recoveryFailureKind,
  evaluateRecoveryAdmission,
  type RecoveryConstraints,
  type RecoveryConstraintBlock,
  type RecoveryTargetEnforcement,
} from "@openkals/plugin/server";
export { hasRecoveryModelAccess } from "@openkals/plugin/server";

export interface RecoveryBinding {
  provider: string;
  model: string;
}

export type QuotaRecoveryBlock =
  | RecoveryConstraintBlock
  | "paused"
  | "canceled"
  | "archived"
  | "cleanup_unconfirmed"
  | "context_not_recorded"
  | "permissions_not_checked"
  | "catalog_not_checked"
  | "owner_not_checked";

export interface QuotaRecoveryInput {
  current: RecoveryBinding;
  /** Only a provider's terminal failure channel, never assistant or tool prose. */
  failure: { error: string; code?: string };
  providers: readonly ProviderSnapshotEntry[];
  blocked?: QuotaRecoveryBlock;
  /** Account-wide unless the provider supplied model-specific evidence. */
  quotaScope?: "provider" | "model";
  excludedProviders?: readonly string[];
  excludedAccounts?: readonly string[];
  excludedBindings?: readonly string[];
  /** Run owners retain role/capability and independent-review eligibility. */
  allowedBindings?: readonly string[];
  constraints?: RecoveryConstraints;
  enforcements?: readonly RecoveryTargetEnforcement[];
}

export function checkQuotaRecoveryConstraints(
  input: Pick<QuotaRecoveryInput, "constraints" | "enforcements">,
  binding: RecoveryBinding | null,
  now: number,
) {
  if (!input.constraints) return null;
  const target =
    binding &&
    (input.enforcements?.find(
      (entry) => entry.binding === `${binding.provider}/${binding.model}`,
    ) ?? {
      binding: `${binding.provider}/${binding.model}`,
      independenceClass: null,
      goal: false,
      tokens: false,
      spendMicros: false,
      attempts: false,
      deadline: false,
    });
  return evaluateRecoveryAdmission(input.constraints, target, now);
}

export type QuotaRecoveryPlan =
  | { kind: "not_quota" }
  | { kind: "blocked"; reason: QuotaRecoveryBlock | "no_available_model" }
  | { kind: "switch"; binding: RecoveryBinding };

/** Explicit budgets and context limits stop work; they do not authorize another account. */
function isProviderQuotaFailure(failure: QuotaRecoveryInput["failure"]): boolean {
  return recoveryFailureKind(failure) === "quota";
}

// Prefer the configured small variants over a provider's often-large default.
const SMALL_MODEL =
  /(?:^|[-_./ :])(?:haiku|flash|mini|nano|lite|small|air|luna|muse)(?:$|[-_./ :])/i;
const LARGE_MODEL = /(?:^|[-_./ :])(?:opus|pro|max)(?:$|[-_./ :])/i;

function modelRank(model: string): number {
  if (LARGE_MODEL.test(model)) return 2;
  if (SMALL_MODEL.test(model)) return 0;
  return 1;
}

/** Aggregators name the credential backend before the first slash; bare IDs prove no account boundary. */
export function recoveryAccount(binding: RecoveryBinding): string {
  if (binding.provider !== "pi" && binding.provider !== "opencode") return binding.provider;
  const slash = binding.model.indexOf("/");
  return slash > 0 ? `${binding.provider}/${binding.model.slice(0, slash)}` : binding.provider;
}

function quotaAccountExclusions(input: QuotaRecoveryInput) {
  const providers = new Set(input.excludedProviders);
  const accounts = new Set(input.excludedAccounts);
  if (input.quotaScope !== "model") {
    const account = recoveryAccount(input.current);
    if (account === input.current.provider) providers.add(account);
    else accounts.add(account);
  }
  return { providers, accounts };
}

function accountIsExcluded(
  provider: string,
  model: AgentModelDefinition,
  excluded: ReadonlySet<string>,
): boolean {
  const account = recoveryAccount({ provider, model: model.id });
  return (
    excluded.has(account) ||
    (account === provider && [...excluded].some((blocked) => blocked.startsWith(`${provider}/`))) ||
    (model.aliases ?? []).some((alias) => excluded.has(recoveryAccount({ provider, model: alias })))
  );
}

function eligibleQuotaBindings(input: QuotaRecoveryInput): RecoveryBinding[] {
  const { providers: excludedProviders, accounts: excludedAccounts } =
    quotaAccountExclusions(input);
  const excludedBindings = new Set(input.excludedBindings);
  excludedBindings.add(`${input.current.provider}/${input.current.model}`);
  const allowed = input.allowedBindings ? new Set(input.allowedBindings) : null;
  const candidates: RecoveryBinding[] = [];
  for (const entry of input.providers) {
    if (
      entry.enabled === false ||
      entry.status !== "ready" ||
      excludedProviders.has(entry.provider)
    )
      continue;
    for (const model of entry.models ?? []) {
      if (model.isSelectable === false || !model.id.trim() || !hasRecoveryModelAccess(entry, model))
        continue;
      const key = `${entry.provider}/${model.id}`;
      if (allowed && !allowed.has(key)) continue;
      if (accountIsExcluded(entry.provider, model, excludedAccounts)) continue;
      if (
        [model.id, ...(model.aliases ?? [])].some((id) =>
          excludedBindings.has(`${entry.provider}/${id}`),
        )
      )
        continue;
      candidates.push({ provider: entry.provider, model: model.id });
    }
  }
  return candidates;
}

/** Shared selection only. The executor must still prove the prior writer stopped. */
export function planQuotaRecovery(input: QuotaRecoveryInput, now = Date.now()): QuotaRecoveryPlan {
  if (input.blocked) return { kind: "blocked", reason: input.blocked };
  if (!isProviderQuotaFailure(input.failure)) return { kind: "not_quota" };
  const admission = checkQuotaRecoveryConstraints(input, null, now);
  if (admission?.kind === "blocked") return admission;
  if (
    input.constraints?.pin.kind === "required" &&
    input.constraints.pin.binding === `${input.current.provider}/${input.current.model}`
  )
    return { kind: "blocked", reason: "pin_required" };
  const candidates: RecoveryBinding[] = [];
  let withheld: RecoveryConstraintBlock | null = null;
  for (const binding of eligibleQuotaBindings(input)) {
    const checked = checkQuotaRecoveryConstraints(input, binding, now);
    if (checked?.kind === "blocked") withheld ??= checked.reason;
    else candidates.push(binding);
  }
  candidates.sort((a, b) => modelRank(a.model) - modelRank(b.model));
  const binding = candidates[0];
  return binding
    ? { kind: "switch", binding }
    : { kind: "blocked", reason: withheld ?? "no_available_model" };
}
