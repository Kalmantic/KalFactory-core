export function applyDistributionProductName(value: string, productName: string): string {
  return value.replace(/Software Factory|open-Factory|openKals|openKal\b/g, () => productName);
}
