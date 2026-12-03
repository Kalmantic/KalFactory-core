import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  APPROVED_PROVIDER_ICON_ASSETS,
  APPROVED_PROVIDER_ICON_BYTES,
  approvedProviderIconAsset,
  type ProviderIconAssetProvenance,
} from "./provider-icon-assets";

const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M0 0h16v16H0z"/></svg>';
const SHA256 = createHash("sha256").update(SVG).digest("hex");
const APPROVED: ProviderIconAssetProvenance = {
  providerId: "claude",
  assetSha256: SHA256,
  sourceUrl: "https://example.test/provider-icons/claude.svg",
  rights: {
    license: "Example redistribution grant",
    evidenceUrl: "https://example.test/provider-icons/rights",
    redistributionAllowed: true,
  },
};

function productionSources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return productionSources(entryPath);
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) return [];
    return [entryPath];
  });
}

describe("provider icon provenance", () => {
  it("ships no provider-specific icon without an affirmative rights record", () => {
    expect(APPROVED_PROVIDER_ICON_ASSETS).toEqual([]);
    expect(APPROVED_PROVIDER_ICON_BYTES).toEqual({});
    expect(approvedProviderIconAsset("claude")).toBeUndefined();
    expect(approvedProviderIconAsset("codex")).toBeUndefined();
    expect(approvedProviderIconAsset("cursor")).toBeUndefined();
  });

  it("binds every future manifest entry to its exact recorded SVG digest", () => {
    for (const asset of APPROVED_PROVIDER_ICON_ASSETS) {
      const svg = APPROVED_PROVIDER_ICON_BYTES[asset.assetSha256];
      expect(svg).toBeDefined();
      expect(createHash("sha256").update(svg!).digest("hex")).toBe(asset.assetSha256);
    }
  });

  it("accepts only one exact provider asset with complete provenance and bytes", () => {
    const bytes = { [SHA256]: SVG };
    expect(approvedProviderIconAsset("claude", [APPROVED], bytes)).toEqual({
      ...APPROVED,
      svg: SVG,
    });
    expect(approvedProviderIconAsset("codex", [APPROVED], bytes)).toBeUndefined();

    for (const invalid of [
      { ...APPROVED, providerId: " claude " },
      { ...APPROVED, assetSha256: "not-a-digest" },
      { ...APPROVED, sourceUrl: "https://" },
      { ...APPROVED, sourceUrl: " https://example.test/provider-icons/claude.svg" },
      { ...APPROVED, rights: { ...APPROVED.rights, evidenceUrl: "" } },
      { ...APPROVED, rights: { ...APPROVED.rights, redistributionAllowed: false } },
    ]) {
      expect(approvedProviderIconAsset("claude", [invalid], bytes)).toBeUndefined();
    }

    expect(approvedProviderIconAsset("claude", [APPROVED, APPROVED], bytes)).toBeUndefined();
    expect(
      approvedProviderIconAsset("claude", [{ ...APPROVED, assetSha256: "a".repeat(64) }], bytes),
    ).toBeUndefined();
  });

  it("keeps provider chrome behind the provenance resolver", () => {
    const sourceRoot = path.resolve(__dirname, "..");
    const bypasses = productionSources(sourceRoot).flatMap((filePath) => {
      const source = readFileSync(filePath, "utf8");
      return /components\/icons\/(?:agy|claude|codex|copilot|minimax|opencode|omp|pi)-icon|entry\.iconSvg|assets\/acp-provider-icons/.test(
        source,
      )
        ? [path.relative(sourceRoot, filePath)]
        : [];
    });
    expect(bypasses).toEqual([]);
  });

  it("does not import unapproved catalog artwork into the production graph", () => {
    const catalogSource = readFileSync(
      path.resolve(__dirname, "../data/acp-provider-catalog.ts"),
      "utf8",
    );
    expect(catalogSource).not.toMatch(/acp-provider-icons|iconSvg|iconId:/);
  });

  it("does not retain legacy ACP artwork outside the approved manifest", () => {
    expect(existsSync(path.resolve(__dirname, "../assets/acp-provider-icons.ts"))).toBe(false);
    const legacyArtworkDirectory = path.resolve(__dirname, "../assets/acp-provider-icons");
    expect(existsSync(legacyArtworkDirectory) ? readdirSync(legacyArtworkDirectory) : []).toEqual(
      [],
    );
  });

  it("keeps loose provider SVGs bound to an approved provenance record", () => {
    const iconDirectory = path.resolve(__dirname, "../../assets/icons");
    const approvedDigests = new Set(
      APPROVED_PROVIDER_ICON_ASSETS.filter(
        (asset) => approvedProviderIconAsset(asset.providerId)?.assetSha256 === asset.assetSha256,
      ).map((asset) => asset.assetSha256),
    );
    const unapproved = (existsSync(iconDirectory) ? readdirSync(iconDirectory) : [])
      .filter((name) => name.endsWith(".svg"))
      .filter((name) => {
        const digest = createHash("sha256")
          .update(readFileSync(path.join(iconDirectory, name)))
          .digest("hex");
        return !approvedDigests.has(digest);
      });
    expect(unapproved).toEqual([]);
  });
});
