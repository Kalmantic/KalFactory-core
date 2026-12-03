import { PiProviderOptionsSchema } from "./providers/pi/options.js";
import { requiresExplicitNativeIntegrations } from "./native-integration-policy.js";
import type { AgentSessionHandoffInput, ManagedAgent } from "./agent-manager.js";
import type {
  AgentCapabilityFlags,
  AgentModelDefinition,
  ProviderSnapshotEntry,
} from "./agent-sdk-types.js";
import type { ProviderDefinition } from "./provider-registry.js";
import type { RecoveryBinding } from "./quota-recovery-policy.js";

type Authority = "read" | "interactive" | "full";
type SourceDefinition = Pick<
  ProviderDefinition,
  "modes" | "defaultModeId" | "isCreateConfigUnattended" | "runtimeDisallowedTools"
>;
type TargetDefinition = Pick<
  ProviderDefinition,
  "modes" | "supportsExactMcpPreapproval" | "runtimeDisallowedTools"
>;
export interface QuotaTargetInput {
  source: Pick<ManagedAgent, "config" | "currentModeId" | "features">;
  sourceDefinition: SourceDefinition;
  targetDefinition: TargetDefinition;
  sourceFamily: string;
  targetFamily: string;
  binding: RecoveryBinding;
  entry: ProviderSnapshotEntry;
  model: AgentModelDefinition;
  capabilities: AgentCapabilityFlags;
  outputSchema?: unknown;
}
type Target = AgentSessionHandoffInput["target"];

function portableCodexAuthority(
  options: NonNullable<QuotaTargetInput["source"]["config"]["providerOptions"]>,
): Authority | null {
  if (Object.keys(options).some((key) => !["sandbox_mode", "approval_policy"].includes(key)))
    return null;
  if (options.sandbox_mode === "read-only" && options.approval_policy === "never") return "read";
  if (options.sandbox_mode === "danger-full-access" && options.approval_policy === "never")
    return "full";
  if (
    ["read-only", "workspace-write"].includes(String(options.sandbox_mode)) &&
    ["on-request", "untrusted"].includes(String(options.approval_policy))
  )
    return "interactive";
  return null;
}

function portableAuthority(input: QuotaTargetInput): Authority | null {
  const { source, sourceDefinition, sourceFamily } = input;
  const options = source.config.providerOptions ?? {};
  const keys = Object.keys(options);
  const piOwnershipOnly =
    sourceFamily === "pi" && PiProviderOptionsSchema.safeParse(options).success;
  if (keys.length > 0 && !piOwnershipOnly)
    return sourceFamily === "codex" ? portableCodexAuthority(options) : null;
  const modeId = source.currentModeId ?? source.config.modeId ?? sourceDefinition.defaultModeId;
  if (sourceFamily === "pi" && modeId === null) return "full"; // Pi has no approval mode; native tool execution is unattended.
  const mode = sourceDefinition.modes.find((candidate) => candidate.id === modeId);
  const unattended = sourceDefinition.isCreateConfigUnattended({
    modeId,
    config: source.config,
    features: source.features,
    availableModes: sourceDefinition.modes,
  });
  if (unattended) return "full";
  if (mode?.colorTier === "planning") return "read";
  return mode ? "interactive" : null;
}

function crossProviderTarget(input: QuotaTargetInput, authority: Authority): Target | null {
  const { binding, entry, targetDefinition, targetFamily } = input;
  const available = new Set(entry.modes?.map((mode) => mode.id));
  if (authority === "full") {
    if (targetFamily === "pi" && entry.modes?.length === 0) return { ...binding };
    const mode =
      entry.modes?.find((candidate) => candidate.isUnattended) ??
      targetDefinition.modes.find(
        (candidate) => candidate.isUnattended && available.has(candidate.id),
      );
    return mode ? { ...binding, modeId: mode.id } : null;
  }
  if (targetFamily === "codex" && available.has("auto")) {
    return {
      ...binding,
      modeId: "auto",
      providerOptions: {
        sandbox_mode: "read-only",
        approval_policy: authority === "read" ? "never" : "on-request",
      },
    };
  }
  if (authority === "read") {
    const mode = targetDefinition.modes.find(
      (candidate) => candidate.colorTier === "planning" && available.has(candidate.id),
    );
    return mode ? { ...binding, modeId: mode.id } : null;
  }
  if (targetFamily === "claude" && available.has("default"))
    return { ...binding, modeId: "default" };
  if (targetFamily === "opencode" && available.has("build"))
    return { ...binding, modeId: "build", providerOptions: { permission: "ask" } };
  return null;
}

function preservesRuntimeRestrictions(input: QuotaTargetInput): boolean {
  const { source } = input;
  if (input.outputSchema && input.capabilities.supportsOutputSchema !== true) return false;
  const denied = input.sourceDefinition.runtimeDisallowedTools;
  if (
    denied.length > 0 &&
    (input.sourceFamily !== input.targetFamily ||
      !denied.every((tool) => input.targetDefinition.runtimeDisallowedTools.includes(tool)))
  )
    return false;
  if (
    source.config.mcpServers &&
    Object.keys(source.config.mcpServers).length > 0 &&
    input.capabilities.supportsMcpServers !== true
  )
    return false;
  return !source.config.toolPolicy || Boolean(input.targetDefinition.supportsExactMcpPreapproval);
}

/** Translate requested host permissions; provider-specific rules cross only compatible native families. */
export function resolveQuotaRecoveryTarget(input: QuotaTargetInput): Target | null {
  const { source, binding, entry, model } = input;
  if (!preservesRuntimeRestrictions(input)) return null;
  if (
    input.sourceFamily === "pi" &&
    !PiProviderOptionsSchema.safeParse(source.config.providerOptions ?? {}).success
  )
    return null;
  let target: Target | null;
  if (input.sourceFamily === input.targetFamily) {
    const modeId =
      source.currentModeId ?? source.config.modeId ?? input.sourceDefinition.defaultModeId;
    if (modeId && !entry.modes?.some((mode) => mode.id === modeId)) return null;
    target = {
      ...binding,
      modeId: modeId ?? undefined,
      providerOptions:
        input.sourceFamily === "pi" && requiresExplicitNativeIntegrations(source.config)
          ? undefined
          : source.config.providerOptions,
      featureValues: source.config.featureValues,
    };
  } else {
    const authority = portableAuthority(input);
    target = authority ? crossProviderTarget(input, authority) : null;
  }
  if (!target) return null;
  if (requiresExplicitNativeIntegrations(source.config))
    target.nativeIntegrationPolicy = "explicit-only";
  const thinking = source.config.thinkingOptionId;
  target.thinkingOptionId = model.thinkingOptions?.some((option) => option.id === thinking)
    ? thinking
    : model.defaultThinkingOptionId;
  return target;
}
