export function applyDistributionProductName(value: string, productName: string): string {
  return value.replace(/open-Factory|openKals|openKal\b/g, () => productName);
}
