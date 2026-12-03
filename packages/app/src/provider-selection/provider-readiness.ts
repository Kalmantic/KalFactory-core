export type ProviderReadinessKind =
  | "ready"
  | "checking"
  | "login_required"
  | "binary_missing"
  | "quota_limited"
  | "model_missing"
  | "unavailable";

export interface ProviderReadiness {
  kind: ProviderReadinessKind;
  /** Needs attention can continue when a fallback exists. Unavailable blocks Start. */
  blocking: boolean;
}

/**
 * Maps a host provider snapshot into the launch readiness table.
 * The snapshot status stays coarse; the error text distinguishes login, binary, quota, and model.
 */
export function classifyProviderReadiness(input: {
  status: string;
  error?: string | null;
  authStatus?: "authenticated" | "unauthenticated" | "unknown";
}): ProviderReadiness {
  if (input.status === "loading") return { kind: "checking", blocking: false };
  if (input.authStatus === "unauthenticated") return { kind: "login_required", blocking: true };
  if (input.status === "ready") return { kind: "ready", blocking: false };

  const error = (input.error ?? "").toLowerCase();
  if (/sign in|log in|login|unauthor|not authenticated/.test(error)) {
    return { kind: "login_required", blocking: true };
  }
  if (/quota|rate limit|exhausted/.test(error)) {
    return { kind: "quota_limited", blocking: false };
  }
  if (/model/.test(error)) {
    return { kind: "model_missing", blocking: true };
  }
  if (/not found|binary|install|enoent|command not found/.test(error)) {
    return { kind: "binary_missing", blocking: true };
  }
  return { kind: "unavailable", blocking: true };
}
