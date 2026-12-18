export type AppDistributionId = "official" | "self-hosted";

export interface AppDistribution {
  id: AppDistributionId;
  productName: "KalFactory R Edition";
  /**
   * The product name shown by the brand lockup. Display only:
   * the product name above stays the baked, packaged identity.
   */
  brandName: "KalFactory R Edition";
  officialAccount: boolean;
  officialUpdater: boolean;
}

const DISTRIBUTIONS: Record<AppDistributionId, AppDistribution> = {
  official: {
    id: "official",
    productName: "KalFactory R Edition",
    brandName: "KalFactory R Edition",
    officialAccount: false,
    officialUpdater: false,
  },
  "self-hosted": {
    id: "self-hosted",
    productName: "KalFactory R Edition",
    brandName: "KalFactory R Edition",
    officialAccount: false,
    officialUpdater: false,
  },
};

export function resolveAppDistribution(marker: unknown): AppDistribution {
  if (marker === undefined || marker === null) return DISTRIBUTIONS["self-hosted"];
  if (typeof marker !== "object" || Array.isArray(marker)) {
    throw new Error("Invalid baked distribution marker");
  }
  const candidate = marker as Record<string, unknown>;
  if (candidate.id !== "official" && candidate.id !== "self-hosted") {
    throw new Error("Invalid baked distribution marker");
  }
  const expected = DISTRIBUTIONS[candidate.id];
  if (
    candidate.productName !== expected.productName ||
    candidate.officialAccount !== expected.officialAccount ||
    candidate.officialUpdater !== expected.officialUpdater
  ) {
    throw new Error("Baked distribution marker does not match its distribution");
  }
  return expected;
}
