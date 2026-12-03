import type { Theme } from "@/styles/theme";
import type { CheckStatus } from "./check-status";

/** CI status text and marks share one semantic theme role; skipped stays neutral. */
export function checkStatusColor(theme: Theme, status: Exclude<CheckStatus, "skipped">): string {
  if (status === "success") return theme.colors.statusSuccess;
  if (status === "failure") return theme.colors.statusDanger;
  return theme.colors.statusWarning;
}
