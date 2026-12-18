export function applyDistributionProductName(value: string, productName: string): string {
  return value.replace(
    /\b(?:Software Factory|[Oo]pen-?Factory|[Oo]penKals|[Oo]penKal|KalFactory)(?! R Edition)\b/g,
    () => productName,
  );
}
