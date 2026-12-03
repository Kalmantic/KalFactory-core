import type { ProviderAuthStatus } from "@openkals/protocol/agent-types";

/** Parse only the provider's account state; never retain account details. */
export function codexAccountAuthStatus(value: unknown): ProviderAuthStatus {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "unknown";
  const response = value as Record<string, unknown>;
  if (typeof response.requiresOpenaiAuth !== "boolean") return "unknown";
  // A cached OpenAI account says nothing about a custom provider's credentials.
  if (!response.requiresOpenaiAuth) return "unknown";
  if (response.account === null) {
    return "unauthenticated";
  }
  if (
    response.account &&
    typeof response.account === "object" &&
    !Array.isArray(response.account) &&
    typeof (response.account as Record<string, unknown>).type === "string" &&
    (response.account as Record<string, string>).type.trim().length > 0
  )
    return "authenticated";
  return "unknown";
}
