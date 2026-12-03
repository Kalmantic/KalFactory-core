export type ProviderStatusTone = "success" | "warning" | "danger" | "muted" | "loading";

export function providerStatusDotColorRole(
  tone: ProviderStatusTone,
): "foreground" | "foregroundMuted" {
  return tone === "success" ? "foreground" : "foregroundMuted";
}
