export interface LocalizedNavItem {
  readonly id: string;
  readonly label: string;
  readonly keywords: readonly string[];
  readonly group?: string;
  readonly groupLabel?: string;
}

export interface LocalizedNavGroup {
  readonly id: string;
  readonly label: string;
}

export interface FilterNavItemsOptions {
  readonly items: readonly LocalizedNavItem[];
  readonly query: string;
  readonly locale?: string;
  readonly groups?: readonly LocalizedNavGroup[];
}

export interface FilteredNavItems {
  readonly items: readonly LocalizedNavItem[];
  readonly groups: readonly LocalizedNavGroup[];
  readonly shown: number;
  readonly total: number;
}

/**
 * Fold Latin accents for search without stripping combining marks from other
 * scripts. Indic vowel signs and conjunct marks therefore remain searchable.
 */
export function normalizeNavSearchText(value: string, locale?: string): string {
  return value
    .toLocaleLowerCase(locale)
    .normalize("NFD")
    .replace(/([a-z])[\u0300-\u036f]+/g, "$1");
}

function resolveGroups(
  items: readonly LocalizedNavItem[],
  groups: readonly LocalizedNavGroup[] | undefined,
): readonly LocalizedNavGroup[] {
  const declared = new Map((groups ?? []).map((group) => [group.id, group]));
  const firstSeen = new Map<string, LocalizedNavGroup>();

  for (const item of items) {
    if (!item.group || firstSeen.has(item.group)) continue;
    firstSeen.set(
      item.group,
      declared.get(item.group) ?? {
        id: item.group,
        label: item.groupLabel ?? item.group,
      },
    );
  }

  const survivingIds = new Set(firstSeen.keys());
  const ordered = (groups ?? []).filter((group) => survivingIds.has(group.id));
  const declaredIds = new Set(ordered.map((group) => group.id));
  const undeclared = [...firstSeen.values()].filter((group) => !declaredIds.has(group.id));
  return [...ordered, ...undeclared];
}

export function filterNavItems({
  items,
  query,
  locale,
  groups,
}: FilterNavItemsOptions): FilteredNavItems {
  const trimmedQuery = query.trim();
  const total = items.length;

  if (trimmedQuery.length === 0) {
    return {
      items,
      groups: resolveGroups(items, groups),
      shown: total,
      total,
    };
  }

  const normalizedQuery = normalizeNavSearchText(trimmedQuery, locale);
  if (normalizedQuery.length === 0) {
    return { items: [], groups: [], shown: 0, total };
  }

  const declaredGroups = new Map((groups ?? []).map((group) => [group.id, group]));
  const matched = items.filter((item) => {
    const groupLabel =
      item.groupLabel ?? (item.group ? declaredGroups.get(item.group)?.label : undefined);
    const searchableText = [item.label, ...item.keywords, groupLabel ?? ""]
      .map((value) => normalizeNavSearchText(value, locale))
      .join(" ");
    return searchableText.includes(normalizedQuery);
  });

  return {
    items: matched,
    groups: resolveGroups(matched, groups),
    shown: matched.length,
    total,
  };
}
