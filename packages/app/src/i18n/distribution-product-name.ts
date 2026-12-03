import type { PostProcessorModule } from "i18next";
import { APP_PRODUCT_NAME } from "@/constants/distribution";
import { applyDistributionProductName } from "./distribution-product-name-contract";

export { applyDistributionProductName } from "./distribution-product-name-contract";

export const distributionProductNamePostProcessor: PostProcessorModule = {
  type: "postProcessor",
  name: "distributionProductName",
  process(value) {
    return applyDistributionProductName(value, APP_PRODUCT_NAME);
  },
};
