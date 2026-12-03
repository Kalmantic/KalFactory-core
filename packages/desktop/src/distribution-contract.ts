export type DesktopDistributionId = "official" | "self-hosted";

export interface DesktopDistribution {
  id: DesktopDistributionId;
  productName: "Software Factory";
  windowTitle: "Software Factory by Open Factory AI";
  officialAccount: boolean;
  officialUpdater: boolean;
  officialOAuthProtocol: boolean;
}

export interface DesktopDisplayNames {
  appName: string;
  windowTitle: string;
}

const DISTRIBUTIONS: Record<DesktopDistributionId, DesktopDistribution> = {
  official: {
    id: "official",
    productName: "Software Factory",
    windowTitle: "Software Factory by Open Factory AI",
    officialAccount: false,
    officialUpdater: false,
    officialOAuthProtocol: false,
  },
  "self-hosted": {
    id: "self-hosted",
    productName: "Software Factory",
    windowTitle: "Software Factory by Open Factory AI",
    officialAccount: false,
    officialUpdater: false,
    officialOAuthProtocol: false,
  },
};

function profile(id: DesktopDistributionId): DesktopDistribution {
  return DISTRIBUTIONS[id];
}

export function resolveDesktopDistribution(input: {
  isPackaged: boolean;
  packagedMarker?: unknown;
  environment?: NodeJS.ProcessEnv;
}): DesktopDistribution {
  if (input.isPackaged) {
    if (input.packagedMarker === undefined || input.packagedMarker === null) {
      return profile("self-hosted");
    }
    if (input.packagedMarker === "official" || input.packagedMarker === "self-hosted") {
      return profile(input.packagedMarker);
    }
    throw new Error("Invalid packaged distribution marker");
  }

  const value = (input.environment ?? process.env).OPENKALS_DISTRIBUTION;
  if (value === undefined || value.trim() === "") return profile("self-hosted");
  if (value === "official" || value === "self-hosted") return profile(value);
  throw new Error(
    `OPENKALS_DISTRIBUTION must be exactly "official" or "self-hosted"; received ${JSON.stringify(value)}`,
  );
}

export function resolveDesktopDisplayNames(input: {
  distribution: DesktopDistribution;
  isPackaged: boolean;
  testAppName?: string;
}): DesktopDisplayNames {
  const developmentOverride = input.isPackaged ? "" : (input.testAppName?.trim() ?? "");
  return {
    appName: developmentOverride || input.distribution.productName,
    windowTitle: developmentOverride || input.distribution.windowTitle,
  };
}
