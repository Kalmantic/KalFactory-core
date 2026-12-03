# Settings nav redesign — spec

**Status:** implemented.
**Surface:** the settings side nav only — `SettingsNav` in `packages/app/src/screens/settings/nav/settings-nav.tsx`.
**Visual reference:** `design/side-nav-cd.html` (open in a browser; theme toggle top-right). `design/side-nav-options.html` holds the four directions this was chosen from.

Review this against `docs/design.md` and `docs/glossary.md`. Where they disagree with this file, they win.

---

## 1. Baseline before implementation

Verified at the initial `b461d04` baseline, not inferred from screenshots. The implementation moved this code into `screens/settings/nav`.

| Fact                                                                   | Location                   |
| ---------------------------------------------------------------------- | -------------------------- |
| App sections: 9 entries; 4 `desktopOnly`, 1 `webOnly`                  | `settings-screen.tsx:144`  |
| Host sections: 11 entries, flat                                        | `settings-screen.tsx:177`  |
| Platform filter applied at render                                      | `settings-screen.tsx:1023` |
| Row: `minHeight: 36`, `paddingVertical: spacing[2]`, `borderRadius.lg` | `settings-screen.tsx:1730` |
| Selected row: `surfaceSidebarHover` background, no border              | `settings-screen.tsx:1742` |
| Group label: `fontSize.base` + `fontWeight.medium`                     | `settings-screen.tsx:1723` |
| Host picker trigger: near-copy of the row style                        | `settings-screen.tsx:1751` |
| Host picker already wraps the canonical `<Combobox>`                   | `settings-screen.tsx:920`  |

Destination counts by platform:

- Electron: 9 App + 11 Host = **20**
- Web browser: 5 App + 11 Host = **16**
- Native: 4 App + 11 Host = **15**

The 20-item case is the one to design for. It is also the one nobody sees in a browser screenshot.

## 2. Corrections to earlier analysis

Two claims in the first review pass were wrong. They are recorded so a reviewer does not re-derive them.

- **Wide rows are not 44px.** They are currently `minHeight: 36`. Compact rows will use a 44px minimum touch target as part of this redesign.
- **Selection does not have a border.** `itemSelected` sets a background and nothing else. What reads as a bordered card in a light-theme screenshot is the `#f4f4f5` → `#fafafa` surface step.

Neither is a current wide-layout bug. The compact minimum is a new touch-target contract, and selection remains borderless.

## 3. Problems this addresses

1. **The host picker is disguised as a destination.** `pickerTrigger` mirrors `item` in height, padding, gap, and radius, so a control that re-scopes the 11 rows beneath it reads as the first of them. Nothing in the layout expresses the scoping relationship.
2. **Group labels are the same size as the rows they label.** `fontSize.base` + `medium` above `fontSize.base` + `normal` is a weak signal, and it gets weaker as groups multiply.
3. **20 destinations, two labels, no filter.**

## 4. Decisions taken

Settled with the product owner. A reviewer may challenge them, but they are not open by default.

| Decision                 | Choice                             | Rejected                                       |
| ------------------------ | ---------------------------------- | ---------------------------------------------- |
| Host sub-groups          | Defaults / Capabilities / Access   | Two groups; no groups                          |
| Projects row             | Stays in the nav, ungrouped at top | Move out of settings                           |
| Light selection contrast | Unchanged                          | `surface0` fill; widening the light hover step |
| Direction                | Grouped + host-as-scope + filter   | Tighten-only; scope-only                       |

## 5. Structure

```
App
  General
  Appearance
  Editor              (web + Electron)
  Shortcuts           (Electron)
  Desktop             ← group label, Electron only
    Integrations
    Notifications
    Permissions
  Support             ← group label
    Diagnostics
    About

[▣] Ks-MacBook-Pro.local        ● ⌃⌄     ← scope header, not a row
    Overview
    Projects
    Usage
    Defaults          ← group label
      Agents
      Terminals
      Workspaces
      Metadata
    Capabilities
      Providers
      Plugins
    Access
      Connections
      Pair device
```

**Grouping rationale.** Every host page except Overview, Projects, and Usage is a settings page — verified in `renderHostSettingsContent` (`settings-screen.tsx:190`) and the page bodies in `screens/settings/host-page.tsx`. Agents, Terminals, Workspaces, and Metadata all configure how new things start out (agent profiles, injected tools, terminal profiles and hooks, auto-archive, metadata generation), so they are **Defaults**. Providers and Plugins are what the host can run — **Capabilities**. Connections and Pair device are who can reach it — **Access**. Overview, Projects, and Usage are places you look rather than settings you tune, so they stay ungrouped at the top.

**Group labels are data, not layout.** Add a `group` field to `SIDEBAR_SECTION_ITEMS` and `HOST_SECTION_ITEMS`, plus separate ordered group registries for App and Host. Render ungrouped items first, then bucket grouped items by registry order. A new destination joins a group by declaring one; array adjacency never controls whether a heading appears.

**A group label renders only when at least one of its items survives platform filtering.** Otherwise web and native draw a "Desktop" heading over nothing.

## 6. Tokens

Every value below already exists in `packages/app/src/styles/theme.ts`. This spec introduces no new tokens.

| Element           | Value                                                         | Change              |
| ----------------- | ------------------------------------------------------------- | ------------------- |
| Wide row height   | `minHeight: 36`                                               | unchanged           |
| Compact row       | `minHeight: 44`                                               | larger touch target |
| Row radius        | `borderRadius.lg` (8)                                         | unchanged           |
| Row padding       | `spacing[2]` (8)                                              | unchanged           |
| Row gap           | `spacing[2]` (8)                                              | unchanged           |
| Icon              | `iconSize.md` (16)                                            | unchanged           |
| Idle row          | `foregroundMuted`                                             | unchanged           |
| Selected row      | `foreground` on `surfaceSidebarHover`                         | unchanged           |
| Top group label   | `fontSize.sm` (12), `fontWeight.medium`, `foregroundMuted`    | was `fontSize.base` |
| Sub-group label   | `fontSize.sm`, `fontWeight.medium`, `foregroundExtraMuted`    | new                 |
| Sub-label spacing | `spacing[3]` above, `spacing[1]` below                        | new                 |
| Wide scope header | `minHeight: 40`, icon `iconSize.lg`, name `fontWeight.medium` | was row-shaped      |
| Compact scope     | `minHeight: 48`                                               | larger touch target |
| Scoped content    | `paddingLeft: spacing[3]` (12)                                | new                 |

`foregroundExtraMuted` on sub-labels is the token `docs/design.md` §3 reserves for chrome that must sit behind muted text. That is exactly what a sub-label is when the rows under it are already muted.

The scope uses indentation without a vertical border. `docs/design.md` uses spacing and surfaces, rather than borders, to structure list-as-page surfaces.

**Alignment.** Icon left edge and label left edge form the two rails. Every row holds both, including rows with no icon. Inside the host scope the rails shift together by the indent, never independently.

## 7. Phases

Each phase is independently shippable and independently reviewable.

### Phase 1 — Extract

Before extraction, `settings-screen.tsx` was 1777 lines. Move the nav out before changing it.

- `screens/settings/nav/settings-nav.tsx` — `SettingsSidebar`, the shared settings-nav item button, `HostPicker`, and styles.
- `screens/settings/nav/nav-items.ts` — both item tables.

Preserve destination order, behavior, and existing test IDs. The extracted module must not carry forward the prohibited `useUnistyles()` pattern; theme leaf icons at module scope with `withUnistyles` as required by `docs/unistyles.md`.

### Phase 2 — Grouping

Add typed group registries, availability metadata, and group membership to both tables. Build the visible model by platform, ungrouped order, and declared group order. Apply the label and responsive density changes from §6.

### Phase 3 — Host as scope

- `pickerTrigger` stops mirroring `item`: responsive scope height, the existing server glyph using the host's configured appearance color, name at `fontWeight.medium`, status dot, and an expanded-state chevron in the trailing slot. When the configured color is `none`, use `foregroundMuted`.
- Always show the host name in this scope control, regardless of the workspace-list badge display preference.
- Host sections move inside an indented container without a border.
- `SidebarSeparator` between App and Host is removed — the scope header is the divider.
- In the no-host branch, keep the existing separation and recovery actions.

### Phase 4 — Filter

Adds the only new control. See §8.

## 8. Filter spec

- **Primitive.** Reuse `components/ui/search-field.tsx`. Extend it only as needed to expose its input handle and keyboard events; keep its existing focus and clear-button styling.
- **Placement.** Pinned above the scroll body, under `<BackHeader>` on compact. `SettingsNav` owns its scroll body in both layouts. Remove the compact parent `ScrollView`; do not nest scroll views.
- **Pipeline.** Build platform-visible items first, resolve their localized searchable fields at the boundary, then pass plain data to `screens/settings/nav/nav-filter.ts`. The pure filter returns matched items, surviving groups, and counts. It has no React or translation dependency.
- **Matching.** Trim the query, apply locale-aware case folding and Unicode normalization, then use substring matching against the translated label, translated keywords, and translated group label. Preserve declared navigation order; v1 has no relevance ranking. Whitespace-only input is browse mode.
- **Keywords are i18n keys, not raw strings.** `keywords` on Appearance covers theme/font/dark; on Terminals, scrollback/shell; on Providers, api key/model. Raw English strings here break in every other locale.
- **Normalization.** Do not remove all Unicode combining marks. Fold Latin diacritics without removing meaningful Devanagari, Kannada, or Tamil marks.
- **Chrome while filtering.** Sub-labels drop. Hide the App label when it has no result. Keep the host scope picker visible whenever hosts exist because it declares and changes the active search scope.
- **Count.** `"{{shown}} of {{total}}"` below the results, `fontSize.sm`, `foregroundExtraMuted`. `total` is the number of platform-visible destinations. Show the count only for an active query.
- **Empty.** "No settings match" plus one ghost "Clear filter". `docs/design.md` §11 sets that pairing as the maximum elaboration.
- **Keyboard.** Keep focus in the field. Up/down wrap through the flattened visible destination order, excluding the host picker. A changed non-empty query highlights the first result. Enter navigates to the highlight. The first Escape clears and retains focus; Escape on an empty query blurs. Selected-route state and keyboard-highlight state are distinct.
- **Focus.** Never auto-focus. Settings opens as a browsing surface on every platform.
- **Lifecycle.** Clear the query after destination navigation, host switching, leaving Settings, or reopening Settings. A locale change re-evaluates the current query if the filter remains mounted.
- **Scope.** Active host only. The nav only ever shows one host's rows.
- **No-host state.** Add Host and built-in-daemon recovery actions remain outside the searchable destination set and do not contribute to `shown` or `total`.
- **Accessibility.** Label the search field and clear action, preserve `accessibilityState.selected` on the routed row, expose `accessibilityState.expanded` on the host picker, mark decorative glyphs/status chrome accordingly, and announce count and empty-state changes. Group labels use heading semantics where supported.

There is no global shortcut or shortcut hint in v1. Cmd/Ctrl+F remains browser find in a plain web tab.

## 9. Interaction with the Kannada / Hindi / Tamil work

Tracked separately, but it constrains this spec.

Devanagari matras, Kannada ottaksharas, and Tamil all extend past the Latin box. **Rows use responsive minimum heights and never a fixed `height`**, so line height can grow. Wide rows use 36px and compact rows use 44px. An earlier draft proposed 32px; that is withdrawn.

Kannada and Tamil strings run materially longer than English, and every row label is `numberOfLines={1}` in a 320px column. Group labels like "Capabilities" become long compounds. A truncation pass on this surface belongs with the locale work, not here.

## 10. Tests

`nav-items.test.ts` and `nav-filter.test.ts`, colocated. Pure functions, real inputs, no mocks, per `docs/testing.md`.

- Stable order, unique IDs, group membership, and declared group order
- Electron 20, browser 16, native 15 platform-visible destinations
- Label, keyword, and group-label matching
- Whitespace, case, composed/decomposed Latin diacritics, and non-Latin combining marks
- Group survival — a group with no surviving items produces no label
- Empty result and platform-visible `shown`/`total`
- Platform-filtered items never match
- All group, keyword, filter, count, and empty-state keys resolve in every current locale resource

Add a targeted browser interaction test for pinning, clear/empty states, arrow wrapping, Enter, two-stage Escape, routed selection versus keyboard highlight, host switching, and the query lifecycle. Preserve existing `settings-host-section-${itemId}` test IDs.

Run one file at a time: `npx vitest run <file> --bail=1`. Do not run the workspace suite.

## 11. QA

Per `docs/qa.md`:

| Platform              | Check                                                                         |
| --------------------- | ----------------------------------------------------------------------------- |
| Electron              | 20 destinations, Desktop group present                                        |
| Web browser           | 16 destinations, Desktop group absent, no orphan label                        |
| iOS + Android compact | 44px touch rows, filter does not auto-focus, keyboard does not cover the list |
| Light + dark          | Selection legible in both; sub-label sits behind row text in both             |

Run functional Agent Device checks on both iOS and Android. Screenshot browsing and filtering on Electron and one native platform, including long translated labels and light/dark themes.

## 12. Out of scope

- Deep content search (matching setting values, not destination names). Needs a searchable index per card.
- Moving Projects out of settings.
- Cross-host filtering.
- Any theme token change.
- The main app sidebar. This spec covers settings only.

## 13. Final product calls

- Keep the group names **Defaults**, **Capabilities**, **Access**, **Desktop**, and **Support** for v1. Revisit them from translation evidence, not before it.
- Keep three host sub-groups. Eleven host destinations justify the additional scan anchors.
- Use indentation without a scope rail border.
- Use the established server glyph and configured host color; do not introduce a filled-initial host identity.
- Use 36px minimum rows on wide layouts and 44px minimum rows on compact layouts.
- Do not auto-focus and do not advertise a keyboard shortcut.
- Reset filtering after navigation instead of adding route-level persistence in v1.

The repository currently has nine app locale resource files. Kannada, Hindi, and Tamil remain separate future work; their script requirements still constrain row geometry and normalization here.
