import { readFileSync } from "node:fs";
import path from "node:path";
import { app } from "electron";
import { resolveDesktopDistribution, type DesktopDistribution } from "./distribution-contract.js";

let cached: DesktopDistribution | null = null;

function readPackagedMarker(): unknown {
  try {
    const metadata = JSON.parse(
      readFileSync(path.join(app.getAppPath(), "package.json"), "utf8"),
    ) as Record<string, unknown>;
    return metadata.openkalsDistribution;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export function getDesktopDistribution(): DesktopDistribution {
  if (cached) return cached;
  cached = resolveDesktopDistribution({
    isPackaged: app.isPackaged,
    packagedMarker: app.isPackaged ? readPackagedMarker() : undefined,
    environment: process.env,
  });
  return cached;
}

export function resetDesktopDistributionForTests(): void {
  cached = null;
}
