export interface ProviderIconAssetProvenance {
  readonly providerId: string;
  readonly assetSha256: string;
  readonly sourceUrl: string;
  readonly rights: {
    readonly license: string;
    readonly evidenceUrl: string;
    readonly redistributionAllowed: boolean;
  };
}

export interface ApprovedProviderIconAsset extends ProviderIconAssetProvenance {
  readonly svg: string;
}

/**
 * Provider artwork is denied by default. Add an entry only with the exact asset
 * bytes and an affirmative source, license, and redistribution record.
 */
export const APPROVED_PROVIDER_ICON_ASSETS: readonly ProviderIconAssetProvenance[] = [];

/** SVG bytes keyed by their lowercase SHA-256 digest. */
export const APPROVED_PROVIDER_ICON_BYTES: Readonly<Record<string, string>> = {};

const SHA256 = /^[a-f0-9]{64}$/;

function isExactHttpsUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.trim() !== value) {
    return false;
  }
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

function isCompleteProvenance(value: unknown): value is ProviderIconAssetProvenance {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Partial<ProviderIconAssetProvenance>;
  const rights = candidate.rights;
  return (
    typeof candidate.providerId === "string" &&
    candidate.providerId.length > 0 &&
    candidate.providerId.trim() === candidate.providerId &&
    typeof candidate.assetSha256 === "string" &&
    SHA256.test(candidate.assetSha256) &&
    isExactHttpsUrl(candidate.sourceUrl) &&
    typeof rights === "object" &&
    rights !== null &&
    typeof rights.license === "string" &&
    rights.license.length > 0 &&
    rights.license.trim() === rights.license &&
    isExactHttpsUrl(rights.evidenceUrl) &&
    rights.redistributionAllowed === true
  );
}

export function approvedProviderIconAsset(
  providerId: string | undefined,
  manifest: readonly unknown[] = APPROVED_PROVIDER_ICON_ASSETS,
  bytesByDigest: Readonly<Record<string, string>> = APPROVED_PROVIDER_ICON_BYTES,
): ApprovedProviderIconAsset | undefined {
  if (!providerId || providerId.trim() !== providerId) {
    return undefined;
  }

  const matches = manifest.filter(
    (candidate): candidate is ProviderIconAssetProvenance =>
      isCompleteProvenance(candidate) && candidate.providerId === providerId,
  );
  if (matches.length !== 1) {
    return undefined;
  }

  const provenance = matches[0];
  const svg = Object.prototype.hasOwnProperty.call(bytesByDigest, provenance.assetSha256)
    ? bytesByDigest[provenance.assetSha256]
    : undefined;
  if (typeof svg !== "string" || svg.trim() !== svg || !/^<svg(?:\s|>)/.test(svg)) {
    return undefined;
  }

  return { ...provenance, svg };
}
