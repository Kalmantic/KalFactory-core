export const POPULAR_PROVIDER_IDS = [
  "claude",
  "codex",
  "copilot",
  "agy",
  "opencode",
  "pi",
] as const;

export function compareProvidersByPopularity(left: string, right: string): number {
  const leftRank = POPULAR_PROVIDER_IDS.indexOf(left as (typeof POPULAR_PROVIDER_IDS)[number]);
  const rightRank = POPULAR_PROVIDER_IDS.indexOf(right as (typeof POPULAR_PROVIDER_IDS)[number]);
  const leftScore = leftRank === -1 ? POPULAR_PROVIDER_IDS.length : leftRank;
  const rightScore = rightRank === -1 ? POPULAR_PROVIDER_IDS.length : rightRank;
  if (leftScore !== rightScore) {
    return leftScore - rightScore;
  }
  return left.localeCompare(right);
}

export function sortProvidersByPopularity<T>(
  items: readonly T[],
  providerId: (item: T) => string,
): T[] {
  return [...items].sort((left, right) =>
    compareProvidersByPopularity(providerId(left), providerId(right)),
  );
}
