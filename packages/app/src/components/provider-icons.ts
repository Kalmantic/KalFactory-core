import { Bot } from "lucide-react-native";
import { createElement, type ComponentType } from "react";
import { SvgXml } from "react-native-svg";
import { approvedProviderIconAsset } from "@/components/provider-icon-assets";

export interface ProviderIconProps {
  size: number;
  color: string;
}

export type ProviderIconComponent = ComponentType<ProviderIconProps>;

export const GenericProviderIcon: ProviderIconComponent = ({ size, color }) =>
  createElement(Bot, {
    size,
    color,
    testID: "provider-icon-generic",
    accessible: false,
    accessibilityElementsHidden: true,
    importantForAccessibility: "no-hide-descendants",
  });

const approvedIconComponents = new Map<string, ProviderIconComponent>();

function createApprovedIcon(
  provider: string,
  assetSha256: string,
  svg: string,
): ProviderIconComponent {
  const ApprovedProviderIcon: ProviderIconComponent = ({ size, color }) =>
    createElement(SvgXml, {
      xml: svg,
      width: size,
      height: size,
      color,
      testID: `provider-icon-approved-${provider}`,
      accessible: false,
      accessibilityElementsHidden: true,
      importantForAccessibility: "no-hide-descendants",
    });
  ApprovedProviderIcon.displayName = `ApprovedProviderIcon(${provider}:${assetSha256})`;
  return ApprovedProviderIcon;
}

function getApprovedProviderIcon(provider: string): ProviderIconComponent | undefined {
  const asset = approvedProviderIconAsset(provider);
  if (!asset) {
    return undefined;
  }
  const cacheKey = `${provider}:${asset.assetSha256}`;
  const cached = approvedIconComponents.get(cacheKey);
  if (cached) {
    return cached;
  }
  const icon = createApprovedIcon(provider, asset.assetSha256, asset.svg);
  approvedIconComponents.set(cacheKey, icon);
  return icon;
}

export function getProviderIcon(provider: string): ProviderIconComponent {
  return getApprovedProviderIcon(provider) ?? GenericProviderIcon;
}
