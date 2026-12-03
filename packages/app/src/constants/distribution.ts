import Constants from "expo-constants";
import { resolveAppDistribution } from "./distribution-contract";

export type { AppDistribution, AppDistributionId } from "./distribution-contract";
export { resolveAppDistribution } from "./distribution-contract";

export const appDistribution = resolveAppDistribution(Constants.expoConfig?.extra?.distribution);
export const APP_PRODUCT_NAME = appDistribution.productName;
export const APP_BRAND_NAME = appDistribution.brandName;
