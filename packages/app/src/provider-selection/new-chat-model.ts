import type { AgentModelDefinition, ProviderSnapshotEntry } from "@openkals/protocol/agent-types";
import { findModelByReference } from "./model-catalog";
import { compareProvidersByPopularity, PREFERRED_READY_PROVIDER_IDS } from "./provider-popularity";

export interface NewChatModelChoice {
  providerId: string;
  modelId: string;
}

type Candidate = NewChatModelChoice & {
  model: AgentModelDefinition | null;
  estimatedCost: number | null;
  authenticated: boolean;
};

// OpenCode's existing catalog rates and the Pi adapter's normalized contract
// are both USD per million tokens. No other metadata.cost has shared semantics.
function estimatedTurnCost(providerId: string, model: AgentModelDefinition): number | null {
  if (model.provider !== providerId) return null;
  let cost: unknown;
  if (providerId === "opencode") cost = model.metadata?.cost;
  else if (providerId === "pi") cost = piCatalogPricing(model);
  if (!cost || typeof cost !== "object" || Array.isArray(cost)) return null;
  const { input, output } = cost as Record<string, unknown>;
  if (
    typeof input !== "number" ||
    typeof output !== "number" ||
    !Number.isFinite(input) ||
    !Number.isFinite(output) ||
    input < 0 ||
    output < 0 ||
    (providerId === "pi" && (input === 0 || output === 0))
  )
    return null;
  const estimate = 3 * input + output;
  return Number.isFinite(estimate) ? estimate : null;
}

function piCatalogPricing(model: AgentModelDefinition): Record<string, unknown> | null {
  const pricing = model.metadata?.tokenPricing;
  if (!pricing || typeof pricing !== "object" || Array.isArray(pricing)) return null;
  const fields = pricing as Record<string, unknown>;
  return fields.currency === "USD" &&
    fields.unit === "per-million-tokens" &&
    fields.source === "provider-catalog" &&
    fields.tiers === undefined
    ? fields
    : null;
}

function preferredReadyChoice(
  candidates: readonly Candidate[],
  providerId: string,
): NewChatModelChoice | null {
  const matches = candidates.filter((candidate) => candidate.providerId === providerId);
  const preferred =
    matches.find((candidate) => candidate.model?.isDefault) ??
    matches.find((candidate) => candidate.modelId.length === 0) ??
    matches[0];
  if (!preferred) return null;
  return { providerId: preferred.providerId, modelId: preferred.modelId };
}

function compareIds(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export function isNewChatCatalogLoading(
  entries: readonly ProviderSnapshotEntry[] | undefined,
): boolean {
  return entries?.some((entry) => entry.enabled && entry.status === "loading") ?? false;
}

function isReadyCandidate(entry: ProviderSnapshotEntry): boolean {
  return (
    entry.enabled &&
    entry.status === "ready" &&
    entry.authStatus !== "unauthenticated" &&
    entry.provider.trim().length > 0
  );
}

function selectableModels(entry: ProviderSnapshotEntry): AgentModelDefinition[] {
  return (entry.models ?? []).filter(
    (model) =>
      model.isSelectable !== false &&
      model.provider === entry.provider &&
      model.id.trim().length > 0,
  );
}

/** An available configured default need not wait for unrelated catalog loads. */
export function resolveExplicitNewChatModel(
  entries: readonly ProviderSnapshotEntry[] | undefined,
  explicitDefault: NewChatModelChoice | null,
): NewChatModelChoice | null {
  if (!explicitDefault?.providerId.trim() || !explicitDefault.modelId.trim()) return null;
  for (const entry of entries ?? []) {
    if (!isReadyCandidate(entry) || entry.provider !== explicitDefault.providerId) continue;
    const model = findModelByReference(selectableModels(entry), explicitDefault.modelId);
    if (model) return { providerId: entry.provider, modelId: model.id };
  }
  return null;
}

/** Select only models advertised as ready by the current host. Prices are per-token ratios. */
export function resolveNewChatModel(input: {
  entries: readonly ProviderSnapshotEntry[];
  explicitDefault: NewChatModelChoice | null;
}): NewChatModelChoice | null {
  const explicit = resolveExplicitNewChatModel(input.entries, input.explicitDefault);
  if (explicit) return explicit;
  const candidates: Candidate[] = [];
  for (const entry of input.entries) {
    if (!isReadyCandidate(entry)) continue;
    // Older hosts do not provide auth status. Treat that as unknown, rather
    // than assuming that an installed CLI has a working login.
    const authenticated = entry.authStatus === "authenticated";
    const models = selectableModels(entry);
    // Some providers choose their model at launch and expose no catalog. Pi and
    // OpenCode enumerate usable models; their explicitly empty catalogs don't
    // establish a usable default. Invalid or hidden models aren't defaults.
    const emptyEnumeratedCatalog =
      entry.models?.length === 0 && (entry.provider === "pi" || entry.provider === "opencode");
    if (!entry.models?.length && !emptyEnumeratedCatalog) {
      candidates.push({
        providerId: entry.provider,
        modelId: "",
        model: null,
        estimatedCost: null,
        authenticated,
      });
    }
    for (const model of models) {
      candidates.push({
        providerId: entry.provider,
        modelId: model.id,
        model,
        estimatedCost: estimatedTurnCost(entry.provider, model),
        authenticated,
      });
    }
  }
  for (const providerId of PREFERRED_READY_PROVIDER_IDS) {
    const preferred = preferredReadyChoice(candidates, providerId);
    if (preferred) return preferred;
  }
  candidates.sort((left, right) => {
    if (left.authenticated !== right.authenticated) return left.authenticated ? -1 : 1;
    if (left.estimatedCost !== null || right.estimatedCost !== null) {
      if (left.estimatedCost === null) return 1;
      if (right.estimatedCost === null) return -1;
      if (left.estimatedCost !== right.estimatedCost)
        return left.estimatedCost - right.estimatedCost;
    }
    if (
      left.estimatedCost === null &&
      Boolean(left.model?.isDefault ?? !left.model) !==
        Boolean(right.model?.isDefault ?? !right.model)
    ) {
      return (left.model?.isDefault ?? !left.model) ? -1 : 1;
    }
    const popularity = compareProvidersByPopularity(left.providerId, right.providerId);
    if (popularity) return popularity;
    return compareIds(left.modelId, right.modelId);
  });
  const choice = candidates[0];
  return choice ? { providerId: choice.providerId, modelId: choice.modelId } : null;
}
