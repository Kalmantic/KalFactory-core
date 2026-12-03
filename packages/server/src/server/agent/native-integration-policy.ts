import type { AgentSessionConfig } from "./agent-sdk-types.js";

/** Older Pi records encode the same isolation through their Factory launch contract. */
export function requiresExplicitNativeIntegrations(
  config: Pick<AgentSessionConfig, "nativeIntegrationPolicy" | "providerOptions">,
): boolean {
  return (
    config.nativeIntegrationPolicy === "explicit-only" ||
    config.providerOptions?.factorySessionGoal !== undefined ||
    config.providerOptions?.factoryManagedGoalContext === true
  );
}
