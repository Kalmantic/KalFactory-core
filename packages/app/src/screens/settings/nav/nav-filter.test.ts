import { describe, expect, it } from "vitest";
import { filterNavItems, normalizeNavSearchText, type LocalizedNavItem } from "./nav-filter";

const GROUPS = [
  { id: "defaults", label: "Defaults" },
  { id: "access", label: "Access" },
] as const;

const ITEMS: readonly LocalizedNavItem[] = [
  {
    id: "appearance",
    label: "Appearance",
    keywords: ["Theme", "Font", "Dark mode"],
  },
  {
    id: "terminals",
    label: "Terminals",
    keywords: ["Scrollback", "Shell"],
    group: "defaults",
  },
  {
    id: "pair-device",
    label: "Pair device",
    keywords: ["QR", "Pairing"],
    group: "access",
  },
];

describe("normalizeNavSearchText", () => {
  it("folds case and Latin diacritics while preserving Indic marks", () => {
    expect(normalizeNavSearchText("École", "en")).toBe("ecole");
    expect(normalizeNavSearchText("İSTANBUL", "en")).toBe("istanbul");
    expect(normalizeNavSearchText("कि", "en")).toContain("ि");
    expect(normalizeNavSearchText("ಕಾ", "en")).toContain("ಾ");
    expect(normalizeNavSearchText("தா", "en")).toContain("ா");
    expect(normalizeNavSearchText("ά", "el")).toContain("́");
  });
});

describe("filterNavItems", () => {
  it("treats an empty or whitespace-only query as browse mode", () => {
    const result = filterNavItems({ items: ITEMS, query: "  \n  ", locale: "en", groups: GROUPS });

    expect(result.items).toEqual(ITEMS);
    expect(result.shown).toBe(3);
    expect(result.total).toBe(3);
    expect(result.groups.map((group) => group.id)).toEqual(["defaults", "access"]);
  });

  it("matches labels, keywords, and group labels without changing declared order", () => {
    expect(
      filterNavItems({ items: ITEMS, query: "  SHELL ", locale: "en", groups: GROUPS }).items.map(
        (item) => item.id,
      ),
    ).toEqual(["terminals"]);
    expect(
      filterNavItems({ items: ITEMS, query: "font", locale: "en", groups: GROUPS }).items.map(
        (item) => item.id,
      ),
    ).toEqual(["appearance"]);
    expect(
      filterNavItems({ items: ITEMS, query: "defaults", locale: "en", groups: GROUPS }).items.map(
        (item) => item.id,
      ),
    ).toEqual(["terminals"]);
  });

  it("matches composed and decomposed Latin accents", () => {
    const items: readonly LocalizedNavItem[] = [
      { id: "one", label: "Café", keywords: [] },
      { id: "two", label: "Résumé", keywords: [] },
    ];

    expect(
      filterNavItems({ items, query: "cafe", locale: "en" }).items.map((item) => item.id),
    ).toEqual(["one"]);
    expect(
      filterNavItems({ items, query: "re\u0301sume\u0301", locale: "en" }).items.map(
        (item) => item.id,
      ),
    ).toEqual(["two"]);
  });

  it("does not strip meaningful Devanagari, Kannada, or Tamil marks", () => {
    const items: readonly LocalizedNavItem[] = [
      { id: "devanagari-base", label: "क", keywords: [] },
      { id: "devanagari-marked", label: "कि", keywords: [] },
      { id: "kannada-base", label: "ಕ", keywords: [] },
      { id: "kannada-marked", label: "ಕಾ", keywords: [] },
      { id: "tamil-base", label: "த", keywords: [] },
      { id: "tamil-marked", label: "தா", keywords: [] },
    ];

    expect(
      filterNavItems({ items, query: "ि", locale: "hi" }).items.map((item) => item.id),
    ).toEqual(["devanagari-marked"]);
    expect(
      filterNavItems({ items, query: "ಾ", locale: "kn" }).items.map((item) => item.id),
    ).toEqual(["kannada-marked"]);
    expect(filterNavItems({ items, query: "ா", locale: "ta" }).items.map((item) => item.id)).toEqual(
      ["tamil-marked"],
    );
  });

  it("returns visible counts and removes groups with no surviving items", () => {
    const result = filterNavItems({ items: ITEMS, query: "pair", locale: "en", groups: GROUPS });

    expect(result.items.map((item) => item.id)).toEqual(["pair-device"]);
    expect(result.shown).toBe(1);
    expect(result.total).toBe(3);
    expect(result.groups).toEqual([{ id: "access", label: "Access" }]);
  });

  it("returns an explicit zero-result state without changing the total", () => {
    const result = filterNavItems({
      items: ITEMS,
      query: "no match",
      locale: "en",
      groups: GROUPS,
    });

    expect(result.items).toEqual([]);
    expect(result.groups).toEqual([]);
    expect(result.shown).toBe(0);
    expect(result.total).toBe(3);
  });
});
