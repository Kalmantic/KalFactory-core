import { describe, expect, it } from "vitest";
import { ACP_PROVIDER_CATALOG } from "./acp-provider-catalog";
import { providerCatalogGroups } from "./provider-catalog-presentation";

describe("providerCatalogGroups", () => {
  it("preserves every supported install entry exactly once and keeps informational items separate", () => {
    const groups = providerCatalogGroups(ACP_PROVIDER_CATALOG, new Set(), "");
    expect(groups.map((group) => group.id)).toEqual(["platforms", "popular", "more"]);
    const items = groups.flatMap((group) => group.entries);
    const supported = items.filter((item) => item.kind === "acp");
    expect(supported.map((item) => item.entry.id).sort()).toEqual(
      ACP_PROVIDER_CATALOG.map((entry) => entry.id).sort(),
    );
    for (const item of supported) {
      expect(item.entry).toBe(ACP_PROVIDER_CATALOG.find((entry) => entry.id === item.entry.id));
    }
    expect(items.filter((item) => item.kind === "external").map((item) => item.entry.id)).toEqual([
      "humanlayer",
      "muse-code",
    ]);
    expect(groups[0].entries.map((item) => item.entry.id)).toEqual([
      "factory-droid",
      "devin",
      "humanlayer",
      "muse-code",
    ]);
  });

  it("keeps editorial ranks stable regardless of catalog input order", () => {
    const groups = providerCatalogGroups(ACP_PROVIDER_CATALOG.toReversed(), new Set(), "");
    expect(groups[1].entries.slice(0, 3).map((item) => item.entry.id)).toEqual([
      "cursor",
      "gemini",
      "cline",
    ]);
    expect(groups[2].entries.slice(0, 3).map((item) => item.entry.id)).toEqual([
      "hermes",
      "grok",
      "qoder",
    ]);
  });

  it("sorts future unranked providers by title then ID after ranked providers", () => {
    const base = ACP_PROVIDER_CATALOG[0];
    const entries = [
      { ...base, id: "z-future", title: "Same" },
      { ...base, id: "a-future", title: "Same" },
      { ...base, id: "first-future", title: "Alpha" },
      ACP_PROVIDER_CATALOG.find((entry) => entry.id === "hermes")!,
    ];
    const more = providerCatalogGroups(entries, new Set(), "").find(
      (group) => group.id === "more",
    )!;
    expect(more.entries.map((item) => item.entry.id)).toEqual([
      "hermes",
      "first-future",
      "a-future",
      "z-future",
    ]);
  });

  it("filters installed IDs and normalized search before dropping empty groups", () => {
    expect(providerCatalogGroups(ACP_PROVIDER_CATALOG, new Set(["cursor"]), " CURSOR ")).toEqual(
      [],
    );
    const description = providerCatalogGroups([], new Set(), " EXPERIMENTAL ACP ");
    expect(description.map((group) => group.id)).toEqual(["platforms"]);
    expect(description[0].entries.map((item) => item.entry.id)).toEqual(["muse-code"]);
    expect(providerCatalogGroups(ACP_PROVIDER_CATALOG, new Set(), "no-such-provider-xyz")).toEqual(
      [],
    );
  });

  it.each(["humanlayer", "muse-code"])(
    "prefers an ACP catalog entry over the external %s entry, even when installed",
    (id) => {
      const entry = { ...ACP_PROVIDER_CATALOG[0], id };
      const uninstalled = providerCatalogGroups([entry], new Set(), id).flatMap(
        (group) => group.entries,
      );
      expect(uninstalled).toEqual([{ kind: "acp", entry }]);
      expect(providerCatalogGroups([entry], new Set([id]), id)).toEqual([]);
    },
  );
});
