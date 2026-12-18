/** One line for the composer: who is answering, which model, and a cost when we have one. */
export function formatSessionStatus(input: {
  providerLabel: string;
  modelId?: string | null;
  estimatedUsd?: number | null;
}): string {
  const parts = [input.providerLabel.trim()];
  const model = input.modelId?.trim();
  if (model) parts.push(model);
  if (typeof input.estimatedUsd === "number" && Number.isFinite(input.estimatedUsd)) {
    parts.push(`~$${input.estimatedUsd.toFixed(2)}`);
  }
  return parts.join(" · ");
}
