import type { DirectProviderFacts, DirectReach } from "./types.js";

// Which model Medic may reason with (Settings → Factory → Medic). A chosen model is used while its
// provider is ready. Otherwise, and on Automatic, the healer takes a model the run it looks at
// already works with, then the first provider in the host's order that is enabled, signed in and
// available. No provider is ever hardcoded. With none ready, Medic asks you
// to sign in instead of reasoning about a failure it cannot reason about.

export interface ProviderReadiness {
  provider: string;
  ready: boolean;
  defaultModel: string | null;
  models: string[];
  /** A mode that cannot change files (plan, read-only or chat); the healer runs only in one. */
  readOnlyMode?: string | null;
  /** The host is still asking this provider; it may be ready in a moment. */
  loading?: boolean;
}

const READ_ONLY_MODE = /plan|read|chat/i;

export type MedicModelStatus =
  | { model: string; reason: "chosen" | "automatic" | "chosen_unavailable" }
  | { model: null; reason: "none_ready" };

export function providerReadiness(
  entries: readonly {
    provider: string;
    status: string;
    enabled?: boolean;
    authStatus?: string;
    models?: readonly { id: string; isDefault?: boolean }[];
    modes?: readonly { id: string; label?: string }[];
  }[],
): ProviderReadiness[] {
  return entries.map((entry) => ({
    provider: entry.provider,
    ready:
      entry.enabled !== false &&
      entry.status === "ready" &&
      entry.authStatus !== "unauthenticated" &&
      (entry.models?.length ?? 0) > 0,
    defaultModel:
      entry.models?.find((model) => model.isDefault)?.id ?? entry.models?.[0]?.id ?? null,
    models: (entry.models ?? []).map((model) => model.id),
    readOnlyMode:
      entry.modes?.find(
        (mode) => READ_ONLY_MODE.test(mode.id) || READ_ONLY_MODE.test(mode.label ?? ""),
      )?.id ?? null,
    loading: entry.status === "loading",
  }));
}

/**
 * The providers Medic reached through their own CLIs, as readiness. A provider whose CLI did not
 * answer, says it is signed out, or failed its check is not ready.
 */
export function directReadiness(facts: readonly DirectProviderFacts[]): ProviderReadiness[] {
  return providerReadiness(
    facts.map((entry) => ({
      provider: entry.provider,
      status: entry.installed && !entry.error ? "ready" : "unavailable",
      enabled: entry.enabled,
      ...(entry.auth ? { authStatus: entry.auth } : {}),
      models: entry.models,
      modes: entry.modes,
    })),
  );
}

function directProblem(entry: DirectProviderFacts): DirectReach["problem"] {
  if (entry.error) return "unanswered";
  if (entry.installed && entry.models.length === 0) return "no_models";
  return null;
}

function signedIn(auth: DirectProviderFacts["auth"]): boolean | null {
  if (auth === "authenticated") return true;
  if (auth === "unauthenticated") return false;
  return null;
}

/** What Settings shows: which providers Medic can reach with the daemon down. */
export function directReach(facts: readonly DirectProviderFacts[]): DirectReach[] {
  const readiness = directReadiness(facts);
  return facts
    .filter((entry) => entry.enabled)
    .map((entry) => {
      const ready = readiness.find((candidate) => candidate.provider === entry.provider);
      const mode = entry.modes.find((candidate) => candidate.id === ready?.readOnlyMode);
      return {
        provider: entry.provider,
        label: entry.label,
        installed: entry.installed,
        signedIn: signedIn(entry.auth),
        readOnlyMode: ready?.readOnlyMode ?? null,
        readOnlyModeLabel: mode?.label ?? null,
        problem: directProblem(entry),
        ready: Boolean(ready?.ready && ready.readOnlyMode && ready.defaultModel),
      };
    });
}

export interface HealerModel {
  provider: string;
  model: string;
  modeId: string;
}

/**
 * The healer's model: your choice when its provider is ready and has a mode that cannot change
 * files. On Automatic, a model the run itself works with comes first, so a run on small models is
 * never diagnosed by a large one; then the first such provider in the host's order. Null when none
 * can run read-only.
 *
 * `avoidProvider` is the provider the run is failing on (out of quota, signed out): a healer
 * started there fails the same way, so every other provider is tried before it.
 */
export function resolveHealerModel(
  choice: string,
  providers: readonly ProviderReadiness[],
  runBindings: readonly string[] = [],
  avoidProvider: string | null = null,
): HealerModel | null {
  const preferred = pickHealerModel(choice, providers, runBindings, avoidProvider);
  if (preferred || !avoidProvider) return preferred;
  return pickHealerModel(choice, providers, runBindings, null);
}

function pickHealerModel(
  choice: string,
  providers: readonly ProviderReadiness[],
  runBindings: readonly string[],
  avoid: string | null,
): HealerModel | null {
  const usable = providers.filter(
    (entry) => entry.ready && entry.readOnlyMode && entry.provider !== avoid,
  );
  const slash = choice.indexOf("/");
  if (choice !== "auto" && slash > 0) {
    const chosen = usable.find((entry) => entry.provider === choice.slice(0, slash));
    if (chosen?.readOnlyMode) {
      return {
        provider: chosen.provider,
        model: choice.slice(slash + 1),
        modeId: chosen.readOnlyMode,
      };
    }
  }
  for (const binding of runBindings) {
    const cut = binding.indexOf("/");
    if (cut <= 0) continue;
    const model = binding.slice(cut + 1);
    const entry = usable.find((candidate) => candidate.provider === binding.slice(0, cut));
    if (!entry?.readOnlyMode) continue;
    if (entry.models.length > 0 && !entry.models.includes(model)) continue;
    return { provider: entry.provider, model, modeId: entry.readOnlyMode };
  }
  const first = usable.find((entry) => entry.defaultModel);
  return first?.readOnlyMode && first.defaultModel
    ? { provider: first.provider, model: smallestModel(first), modeId: first.readOnlyMode }
    : null;
}

// A name token must stand alone: "gemini" is not "mini" and "minimax" is not "mini".
const SMALL_MODEL_NAME = /(?:^|[-_./ :])(?:haiku|flash|mini|nano|lite|small|air)(?:$|[-_./ :])/i;
const MID_MODEL_NAME = /(?:^|[-_./ :])sonnet(?:$|[-_./ :])/i;

/**
 * The provider's smallest model by name, else its default. A provider's default is often its
 * largest model; the healer only reads and explains, so it must not spend that on a small run.
 */
function smallestModel(entry: ProviderReadiness): string {
  const tier = (model: string) => {
    if (SMALL_MODEL_NAME.test(model)) return 0;
    if (MID_MODEL_NAME.test(model)) return 1;
    return 2;
  };
  let best = entry.defaultModel ?? "";
  for (const model of entry.models) {
    if (tier(model) < tier(best)) best = model;
  }
  return best;
}

export function resolveMedicModel(
  choice: string,
  providers: readonly ProviderReadiness[],
): MedicModelStatus {
  const slash = choice.indexOf("/");
  if (choice !== "auto" && slash > 0) {
    const provider = choice.slice(0, slash);
    const model = choice.slice(slash + 1);
    const chosen = providers.find((entry) => entry.provider === provider);
    if (chosen?.ready && (chosen.models.length === 0 || chosen.models.includes(model))) {
      return { model: choice, reason: "chosen" };
    }
  }
  const first = providers.find((entry) => entry.ready && entry.defaultModel);
  if (!first?.defaultModel) return { model: null, reason: "none_ready" };
  return {
    model: `${first.provider}/${first.defaultModel}`,
    reason: choice === "auto" ? "automatic" : "chosen_unavailable",
  };
}
