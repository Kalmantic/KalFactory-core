/** Resolve a model's familiar mark when its identity is unambiguous. */
export function resolveAgentTabIconProvider(provider: string, model: string | null): string {
  const normalized = model?.trim().toLowerCase() ?? "";
  const modelId = normalized.split("/").at(-1) ?? "";
  if (modelId.startsWith("claude-") || normalized.startsWith("anthropic/")) return "claude";
  if (/^(gpt-|o\d(?:-|$))/.test(modelId) || normalized.startsWith("openai/")) return "codex";
  if (modelId.startsWith("gemini-") || normalized.startsWith("google/")) return "gemini";
  return provider;
}

/** Use the folder as a stable short label until the agent has a title. */
export function resolveAgentTabLabel(title: string | null, cwd: string | null): string | null {
  const normalizedTitle = title?.trim();
  if (normalizedTitle && normalizedTitle.toLowerCase() !== "new agent") return normalizedTitle;
  const parts = cwd
    ?.trim()
    .split(/[\\/]+/)
    .filter(Boolean);
  return parts?.at(-1) ?? null;
}
